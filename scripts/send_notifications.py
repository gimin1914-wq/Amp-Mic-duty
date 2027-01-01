#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
앰프/마이크 임명 — 예약 푸시 발송기 (send_notifications.py)
===============================================================================
역할
  Firestore에서 임명표(assignments) · 승인된 사용자(users) · FCM 토큰 · 알림 설정을 읽어,
  지금 시각(한국 시간 KST) 기준으로 "보낼 때가 된" 알림을 골라 FCM(Web Push)으로 보내고
  sentLogs 에 기록합니다. 같은 알림은 한 번만 발송합니다(문서 ID = 중복 방지 키).

실행 예
  python scripts/send_notifications.py                 # 실제 발송
  python scripts/send_notifications.py --dry-run       # 발송 없이 무엇을 보낼지만 출력
  python scripts/send_notifications.py --now "2027-01-06 20:05"   # 특정 시각으로 시험
  python scripts/send_notifications.py --self-test     # Firebase 없이 규칙 자체를 검사

필요한 환경 변수
  FIREBASE_SERVICE_ACCOUNT : Firebase 서비스 계정 JSON 문자열(또는 그 파일 경로)  [필수]
  APP_BASE_URL             : 배포 주소 (선택, 기본값 https://<프로젝트ID>.web.app/)
  DRY_RUN=1                : --dry-run 과 같음 (선택)

알림 규칙 (public/app.js 의 triggersFor 와 동일)
  · 하루 전 저녁 20:00          (집회 전날 저녁 8시)
  · 하루 전 같은 시각            (집회 시작 24시간 전)
  · 당일 3시간 전 / 2시간 전 / 1시간 전   (집회 시작 기준)
  · 도착 30분 전                 (도착 시각 30분 전, 오디오·비디오 담당만)
  · 같은 사람에게 같은 시각에 겹치는 알림(예: 오디오의 '1시간 전'과 '도착 30분 전'은 모두 18:30)은
    하나로 합쳐서 보냅니다.
  · 예정 시각이 지난 뒤 GRACE_MINUTES(기본 60분) 안에 실행된 경우에만 발송합니다.
    (GitHub Actions 무료 cron 은 몇 분~십수 분 늦게 실행될 수 있어서 여유를 둡니다.)
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import urllib.parse
from typing import Any, Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# 상수 (public/app.js 와 같은 값)
# ---------------------------------------------------------------------------
KST = dt.timezone(dt.timedelta(hours=9))
GRACE_MINUTES_DEFAULT = 60
MAX_ATTEMPTS = 3
DUTY_KEYS = ("mic1", "mic2", "audio", "video")
DUTY_LABELS = {
    "mic1": "이동 마이크 1",
    "mic2": "이동 마이크 2",
    "audio": "오디오",
    "video": "비디오",
}
NOTIFY_ORDER = ("dayBeforeEvening", "dayBeforeSame", "hours3", "hours2", "hours1", "arrival30")
DEFAULT_NOTIFY = {
    "dayBeforeEvening": True,
    "dayBeforeSame": False,
    "hours3": True,
    "hours2": False,
    "hours1": True,
    "arrival30": True,
}
AV_DUTIES = ("audio", "video")

# ---------------------------------------------------------------------------
# 시간 도우미 (모두 KST 기준)
# ---------------------------------------------------------------------------


def parse_date(value: str) -> dt.date:
    """'YYYY-MM-DD' -> date"""
    return dt.date.fromisoformat(str(value).strip()[:10])


def parse_hhmm(value: str) -> Tuple[int, int]:
    """'HH:MM' -> (시, 분)"""
    text = str(value).strip()
    parts = text.split(":")
    if len(parts) < 2:
        raise ValueError("시각 형식이 올바르지 않습니다: %r" % value)
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError("시각 범위가 올바르지 않습니다: %r" % value)
    return hour, minute


def kst_datetime(day: dt.date, hhmm: str) -> dt.datetime:
    hour, minute = parse_hhmm(hhmm)
    return dt.datetime(day.year, day.month, day.day, hour, minute, tzinfo=KST)


def time12(hhmm: str) -> str:
    """'19:30' -> '오후 7:30'"""
    hour, minute = parse_hhmm(hhmm)
    ampm = "오전" if hour < 12 else "오후"
    hour12 = hour % 12 or 12
    return "%s %d:%02d" % (ampm, hour12, minute)


def fmt_relative_day(at: dt.datetime, meeting_date: dt.date) -> str:
    """알림 시점이 집회 날짜 기준으로 오늘/내일/며칠인지"""
    diff = (meeting_date - at.astimezone(KST).date()).days
    if diff == 0:
        return "오늘"
    if diff == 1:
        return "내일"
    local = at.astimezone(KST)
    return "%d월 %d일" % (local.month, local.day)


def kst_now() -> dt.datetime:
    return dt.datetime.now(tz=KST).replace(microsecond=0)


def parse_now(text: Optional[str]) -> dt.datetime:
    """--now 값 해석: 'YYYY-MM-DD HH:MM' (KST)"""
    if not text:
        return kst_now()
    text = text.strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            parsed = dt.datetime.strptime(text, fmt)
            return parsed.replace(tzinfo=KST)
        except ValueError:
            continue
    raise SystemExit("--now 형식은 '2027-01-06 20:05' 처럼 입력해 주세요.")


# ---------------------------------------------------------------------------
# 임명표 / 알림 규칙
# ---------------------------------------------------------------------------


def normalize_settings(settings: Any) -> Dict[str, bool]:
    """사용자 알림 설정이 없는 항목은 기본값으로 채웁니다."""
    source = settings if isinstance(settings, dict) else {}
    out: Dict[str, bool] = {}
    for key in NOTIFY_ORDER:
        value = source.get(key)
        out[key] = value if isinstance(value, bool) else bool(DEFAULT_NOTIFY[key])
    return out


def duty_list(assignment: Dict[str, Any], name: str) -> List[str]:
    """한 집회에서 이 사람에게 배정된 임명 키 목록 (mic1/mic2/audio/video)"""
    if not name:
        return []
    return [k for k in DUTY_KEYS if (assignment.get(k) or "") == name]


def assignment_people(assignment: Dict[str, Any]) -> List[Tuple[str, List[str]]]:
    """{사람 이름: [임명 키...]} (나타난 순서 유지)"""
    order: List[str] = []
    duties: Dict[str, List[str]] = {}
    for key in DUTY_KEYS:
        name = (assignment.get(key) or "").strip()
        if not name:
            continue
        if name not in duties:
            duties[name] = []
            order.append(name)
        duties[name].append(key)
    return [(name, duties[name]) for name in order]


def arrival_hhmm(assignment: Dict[str, Any]) -> str:
    """도착 시각. 비어 있으면 시작 30분 전으로 계산합니다."""
    value = assignment.get("arrivalTime")
    if isinstance(value, str) and value.strip():
        try:
            parse_hhmm(value)
            return value.strip()
        except ValueError:
            pass
    start = kst_datetime(parse_date(assignment["date"]), assignment["startTime"])
    earlier = start - dt.timedelta(minutes=30)
    return "%02d:%02d" % (earlier.hour, earlier.minute)


def triggers_for(
    assignment: Dict[str, Any], duties: List[str], settings: Any
) -> List[Dict[str, Any]]:
    """
    한 사람 · 한 집회에 대해 알림이 나갈 시각 목록.
    반환: [{'at': datetime(KST), 'types': ['hours1', 'arrival30']}, ...] (시각 오름차순, 같은 시각은 합침)
    """
    st = normalize_settings(settings)
    day = parse_date(assignment["date"])
    start = kst_datetime(day, assignment["startTime"])
    arrive = kst_datetime(day, arrival_hhmm(assignment))
    has_av = any(d in AV_DUTIES for d in duties)

    candidates: List[Tuple[str, dt.datetime]] = []
    if st["dayBeforeEvening"]:
        prev_evening = dt.datetime.combine(day - dt.timedelta(days=1), dt.time(20, 0), tzinfo=KST)
        candidates.append(("dayBeforeEvening", prev_evening))
    if st["dayBeforeSame"]:
        candidates.append(("dayBeforeSame", start - dt.timedelta(hours=24)))
    if st["hours3"]:
        candidates.append(("hours3", start - dt.timedelta(hours=3)))
    if st["hours2"]:
        candidates.append(("hours2", start - dt.timedelta(hours=2)))
    if st["hours1"]:
        candidates.append(("hours1", start - dt.timedelta(hours=1)))
    if st["arrival30"] and has_av:
        candidates.append(("arrival30", arrive - dt.timedelta(minutes=30)))

    merged: Dict[dt.datetime, List[str]] = {}
    for key, at in candidates:
        merged.setdefault(at, []).append(key)

    result: List[Dict[str, Any]] = []
    for at in sorted(merged.keys()):
        types = [t for t in NOTIFY_ORDER if t in merged[at]]
        result.append({"at": at, "types": types})
    return result


def trigger_key(assignment: Dict[str, Any], name: str, at: dt.datetime) -> str:
    """중복 방지 키 — Firestore sentLogs 문서 ID 로도 사용 (app.js triggerKey 와 동일)"""
    local = at.astimezone(KST)
    stamp = "%02d%02d-%02d%02d" % (local.month, local.day, local.hour, local.minute)
    return "%s__%s__%s" % (assignment["date"], name, stamp)


def build_message(
    assignment: Dict[str, Any],
    duties: List[str],
    types: List[str],
    name: str,
    at: dt.datetime,
) -> Dict[str, Any]:
    """푸시 알림 제목/본문/링크 (app.js buildMessage 와 동일한 문구)"""
    day = parse_date(assignment["date"])
    start_hhmm = assignment["startTime"]
    arrive_hhmm = arrival_hhmm(assignment)
    av_keys = [k for k in duties if k in AV_DUTIES]
    mic_keys = [k for k in duties if k in ("mic1", "mic2")]

    parts: List[str] = []
    if av_keys:
        parts.append(
            "회중 앰프 %s 담당입니다. %s까지 도착해 주세요. (집회 시작 30분 전)"
            % ("·".join(DUTY_LABELS[k] for k in av_keys), time12(arrive_hhmm))
        )
    if mic_keys:
        parts.append(
            "%s 담당입니다. %s 집회 시작입니다."
            % ("·".join(DUTY_LABELS[k] for k in mic_keys), time12(start_hhmm))
        )
    body = "%s — %s" % (name, " ".join(parts))
    duty_title = "·".join(DUTY_LABELS[k] for k in duties)
    rel = fmt_relative_day(at, day)
    title = "[임명] %s %s 집회 · %s" % (rel, time12(start_hhmm), duty_title)

    return {
        "title": title,
        "body": body,
        "url": "./?tab=my&date=" + urllib.parse.quote(assignment["date"]),
        "tag": "duty-%s-%s" % (assignment["date"], at.astimezone(KST).strftime("%m%d-%H%M")),
        "date": assignment["date"],
        "name": name,
        "duties": ",".join(duties),
        "types": ",".join(types),
    }


def collect_due(
    assignments: List[Dict[str, Any]],
    users_by_name: Dict[str, Dict[str, Any]],
    now: dt.datetime,
    grace_minutes: int = GRACE_MINUTES_DEFAULT,
) -> List[Dict[str, Any]]:
    """
    now 시각에 "보낼 때가 된" 알림을 모두 모읍니다.
    · 예정 시각 <= now <= 예정 시각 + grace
    · 승인된 사용자이고, 알림 설정이 켜져 있는 항목만
    (기기 토큰 유무는 여기서 따지지 않고 발송 단계에서 확인합니다.)
    """
    grace = dt.timedelta(minutes=grace_minutes)
    out: List[Dict[str, Any]] = []
    for assignment in assignments:
        if not assignment.get("date") or not assignment.get("startTime"):
            continue
        for name, duties in assignment_people(assignment):
            user = users_by_name.get(name)
            if not user:
                continue
            if user.get("status") != "approved":
                continue
            for trig in triggers_for(assignment, duties, user.get("notify")):
                at = trig["at"]
                if at <= now <= at + grace:
                    out.append(
                        {
                            "key": trigger_key(assignment, name, at),
                            "assignment": assignment,
                            "name": name,
                            "duties": duties,
                            "types": trig["types"],
                            "at": at,
                            "user": user,
                            "message": build_message(assignment, duties, trig["types"], name, at),
                        }
                    )
    out.sort(key=lambda item: (item["at"], item["key"]))
    return out


# ---------------------------------------------------------------------------
# 토큰 / URL 도우미
# ---------------------------------------------------------------------------


def extract_tokens(user: Dict[str, Any]) -> List[str]:
    """fcmTokens 에서 토큰 문자열만 (중복 제거). [{token:...}] 또는 ['...'] 모두 지원."""
    raw = user.get("fcmTokens") or []
    tokens: List[str] = []
    if not isinstance(raw, list):
        return tokens
    for item in raw:
        token = item.get("token") if isinstance(item, dict) else item
        if isinstance(token, str) and token and token not in tokens:
            tokens.append(token)
    return tokens


def resolve_base_url(project_id: Optional[str]) -> Optional[str]:
    env = (os.environ.get("APP_BASE_URL") or "").strip()
    if env:
        return env if env.endswith("/") else env + "/"
    if project_id:
        return "https://%s.web.app/" % project_id
    return None


def absolute_link(base_url: Optional[str], relative_url: str) -> Optional[str]:
    if not base_url:
        return None
    url = relative_url
    if url.startswith("./"):
        url = url[2:]
    if url.startswith("/"):
        url = url[1:]
    return base_url + url


# ---------------------------------------------------------------------------
# Firebase (지연 import: --self-test 는 firebase-admin 없이도 동작)
# ---------------------------------------------------------------------------


def init_firebase():
    """환경 변수에서 서비스 계정을 읽어 Firestore 클라이언트와 messaging 모듈을 준비합니다."""
    try:
        import firebase_admin
        from firebase_admin import credentials, firestore, messaging
    except ImportError as exc:  # pragma: no cover
        raise SystemExit(
            "firebase-admin 패키지가 필요합니다. `pip install -r scripts/requirements.txt` 를 먼저 실행해 주세요. (%s)" % exc
        )

    raw = (os.environ.get("FIREBASE_SERVICE_ACCOUNT") or "").strip()
    project_id: Optional[str] = None
    if raw:
        if os.path.isfile(raw):
            cred = credentials.Certificate(raw)
        else:
            try:
                info = json.loads(raw)
            except json.JSONDecodeError as exc:
                raise SystemExit("FIREBASE_SERVICE_ACCOUNT 값이 올바른 JSON 이 아닙니다: %s" % exc)
            if not isinstance(info, dict) or "private_key" not in info:
                raise SystemExit("FIREBASE_SERVICE_ACCOUNT 안에 서비스 계정 키(private_key 등)가 없습니다.")
            # GitHub Secret 에 붙여 넣으며 private_key 의 줄바꿈이 이중 이스케이프된 경우 보정
            pk = info.get("private_key", "")
            if "\\n" in pk and "\n" not in pk:
                info["private_key"] = pk.replace("\\n", "\n")
            project_id = info.get("project_id")
            cred = credentials.Certificate(info)
    elif os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"):
        cred = credentials.Certificate(os.environ["GOOGLE_APPLICATION_CREDENTIALS"])
    else:
        raise SystemExit(
            "FIREBASE_SERVICE_ACCOUNT 환경 변수가 없습니다. "
            "Firebase 콘솔 → 프로젝트 설정 → 서비스 계정 → 새 비공개 키 생성(JSON) 값을 GitHub Secret 에 넣어 주세요."
        )

    project_id = project_id or getattr(cred, "project_id", None)
    if not firebase_admin._apps:
        firebase_admin.initialize_app(cred)
    db = firestore.client()
    return db, messaging, project_id


def load_assignments(db) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for doc in db.collection("assignments").stream():
        data = doc.to_dict() or {}
        data.setdefault("id", doc.id)
        if data.get("date") and data.get("startTime"):
            items.append(data)
    items.sort(key=lambda a: a["date"])
    return items


def load_users(db) -> Dict[str, Dict[str, Any]]:
    users: Dict[str, Dict[str, Any]] = {}
    for doc in db.collection("users").where("status", "==", "approved").stream():
        data = doc.to_dict() or {}
        data["_docId"] = doc.id
        if data.get("status") != "approved":
            continue
        name = (data.get("name") or doc.id or "").strip()
        if name:
            users[name] = data
    return users


# ---------------------------------------------------------------------------
# 발송
# ---------------------------------------------------------------------------


def push_to_tokens(messaging, tokens: List[str], item: Dict[str, Any], base_url: Optional[str]):
    """FCM 으로 각 기기에 발송. (성공 수, 무효 토큰 목록, 오류 메시지 목록, 메시지 ID 목록) 반환."""
    msg = item["message"]
    link = absolute_link(base_url, msg["url"])
    icon_url = absolute_link(base_url, "icons/icon-192.png")

    data_payload = {
        "title": msg["title"],
        "body": msg["body"],
        "url": msg["url"],
        "tag": msg["tag"],
        "date": msg["date"],
        "name": msg["name"],
        "duties": msg["duties"],
        "types": msg["types"],
        "key": item["key"],
    }

    invalid_errors = tuple(
        cls
        for cls in (
            getattr(messaging, "UnregisteredError", None),
            getattr(messaging, "SenderIdMismatchError", None),
            getattr(messaging, "InvalidArgumentError", None),
        )
        if isinstance(cls, type)
    )

    ok_count = 0
    invalid_tokens: List[str] = []
    errors: List[str] = []
    message_ids: List[str] = []

    for token in tokens:
        webpush_kwargs: Dict[str, Any] = {
            "headers": {"Urgency": "high", "TTL": "3600"},
            "notification": messaging.WebpushNotification(
                title=msg["title"],
                body=msg["body"],
                icon=icon_url,
                badge=icon_url,
                tag=msg["tag"],
                renotify=True,
            ),
        }
        if link:
            webpush_kwargs["fcm_options"] = messaging.WebpushFCMOptions(link=link)
        try:
            base_kwargs = dict(
                # iOS 홈 화면 웹앱(FCM)은 최상위 notification 이 있어야 서비스 워커를 깨웁니다.
                notification=messaging.Notification(title=msg["title"], body=msg["body"]),
                data=data_payload,
                webpush=messaging.WebpushConfig(**webpush_kwargs),
            )
            # firebase-admin 7.8+ 에서는 token 인자가 fid 로 바뀌어(토큰은 deprecated) fid 를 먼저 시도합니다.
            try:
                message = messaging.Message(fid=token, **base_kwargs)
            except TypeError:
                message = messaging.Message(token=token, **base_kwargs)
            response = messaging.send(message)
            ok_count += 1
            message_ids.append(str(response))
        except Exception as exc:  # noqa: BLE001 - 토큰별 오류를 기록하고 계속 진행
            if invalid_errors and isinstance(exc, invalid_errors):
                invalid_tokens.append(token)
            errors.append("%s: %s" % (type(exc).__name__, str(exc)[:200]))
    return ok_count, invalid_tokens, errors, message_ids


def remove_tokens(db, user: Dict[str, Any], bad_tokens: List[str]) -> None:
    """무효가 된 기기 토큰을 사용자 문서에서 지웁니다."""
    bad = set(bad_tokens)
    if not bad:
        return
    doc_id = user.get("_docId") or user.get("name")
    if not doc_id:
        return
    ref = db.collection("users").document(doc_id)
    snap = ref.get()
    if not snap.exists:
        return
    data = snap.to_dict() or {}
    current = data.get("fcmTokens") or []
    kept = []
    for item in current:
        token = item.get("token") if isinstance(item, dict) else item
        if token in bad:
            continue
        kept.append(item)
    try:
        ref.update({"fcmTokens": kept})
    except Exception as exc:  # noqa: BLE001
        print("  ! 무효 토큰 정리 실패: %s" % exc)


def cleanup_old_logs(db, now: dt.datetime, days: int) -> int:
    """오래된 발송 로그 정리 (기본 90일)."""
    if days <= 0:
        return 0
    cutoff_ms = int((now - dt.timedelta(days=days)).timestamp() * 1000)
    removed = 0
    try:
        query = db.collection("sentLogs").where("sentAtMs", "<", cutoff_ms).limit(200)
        for _ in range(10):  # 한 번에 최대 2000개
            docs = list(query.stream())
            if not docs:
                break
            batch = db.batch()
            for doc in docs:
                batch.delete(doc.reference)
            batch.commit()
            removed += len(docs)
            if len(docs) < 200:
                break
    except Exception as exc:  # noqa: BLE001
        print("  ! 오래된 로그 정리 실패: %s" % exc)
    return removed


def run(
    dry_run: bool = False,
    now: Optional[dt.datetime] = None,
    grace_minutes: int = GRACE_MINUTES_DEFAULT,
    cleanup_days: int = 90,
    verbose: bool = False,
) -> int:
    """한 번 실행. 반환값: 발송(또는 dry-run 대상) 건수."""
    now = now or kst_now()
    db, messaging, project_id = init_firebase()
    base_url = resolve_base_url(project_id)

    print("== 앰프/마이크 임명 발송기 ==")
    print("시각(KST): %s | 허용 지연: %d분 | 프로젝트: %s | 주소: %s%s" % (
        now.strftime("%Y-%m-%d %H:%M:%S"), grace_minutes, project_id or "?", base_url or "(미정)", " | DRY-RUN" if dry_run else ""
    ))

    assignments = load_assignments(db)
    users = load_users(db)
    due = collect_due(assignments, users, now, grace_minutes)
    print("임명표 %d개 · 승인 사용자 %d명 · 지금 보낼 알림 %d건" % (len(assignments), len(users), len(due)))
    if verbose:
        for item in due:
            print("  · %s | %s | %s" % (item["key"], item["at"].strftime("%m-%d %H:%M"), item["message"]["title"]))

    sent = skipped = duplicate = failed = 0

    for item in due:
        key = item["key"]
        msg = item["message"]
        ref = db.collection("sentLogs").document(key)
        prev_attempts = 0
        try:
            snap = ref.get()
        except Exception as exc:  # noqa: BLE001
            print("  ! sentLogs 읽기 실패 (%s): %s" % (key, exc))
            continue
        if snap.exists:
            prev = snap.to_dict() or {}
            if prev.get("ok") is True:
                duplicate += 1
                continue
            prev_attempts = int(prev.get("attempts") or 0)
            if prev_attempts >= MAX_ATTEMPTS:
                duplicate += 1
                continue

        tokens = extract_tokens(item["user"])
        base_doc = {
            "key": key,
            "kind": "scheduled",
            "date": msg["date"],
            "name": msg["name"],
            "duties": msg["duties"],
            "types": msg["types"],
            "dutiesKey": "+".join(item["duties"]),
            "typeKey": "+".join(item["types"]),
            "title": msg["title"],
            "body": msg["body"],
            "atMs": int(item["at"].timestamp() * 1000),
            "atIso": item["at"].isoformat(),
            "sentAtMs": int(now.timestamp() * 1000),
            "sentAtIso": now.isoformat(),
        }

        if not tokens:
            print("  - 건너뜀 %s — 알림을 켠 기기가 없음" % key)
            skipped += 1
            if not dry_run:
                try:
                    ref.set(dict(base_doc, ok=False, status="skipped", reason="알림 기기 없음", attempts=MAX_ATTEMPTS, tokenCount=0, successCount=0, failureCount=0))
                except Exception as exc:  # noqa: BLE001
                    print("    ! 기록 실패: %s" % exc)
            continue

        if dry_run:
            print("  * [dry-run] %s | %s | 기기 %d대\n      %s\n      %s" % (key, item["at"].strftime("%m-%d %H:%M"), len(tokens), msg["title"], msg["body"]))
            sent += 1
            continue

        ok_count, invalid_tokens, errors, message_ids = push_to_tokens(messaging, tokens, item, base_url)
        ok = ok_count > 0
        attempts = prev_attempts + 1
        if ok:
            sent += 1
            print("  ✓ 발송 %s | %s | 기기 %d/%d대" % (key, item["at"].strftime("%m-%d %H:%M"), ok_count, len(tokens)))
        else:
            failed += 1
            print("  ✗ 실패 %s | %d대 모두 실패: %s" % (key, len(tokens), "; ".join(errors[:2])))

        try:
            ref.set(dict(
                base_doc,
                ok=ok,
                status="sent" if ok else "failed",
                attempts=attempts,
                tokenCount=len(tokens),
                successCount=ok_count,
                failureCount=len(errors),
                messageIds=message_ids[:3],
                errors=errors[:5],
                invalidTokensRemoved=len(invalid_tokens),
            ))
        except Exception as exc:  # noqa: BLE001
            print("    ! 발송 기록 저장 실패: %s" % exc)

        if invalid_tokens:
            remove_tokens(db, item["user"], invalid_tokens)
            print("    · 무효 토큰 %d개를 사용자 문서에서 정리했습니다." % len(invalid_tokens))

    removed = 0
    if not dry_run and cleanup_days > 0:
        removed = cleanup_old_logs(db, now, cleanup_days)

    print("완료: 발송 %d · 건너뜀 %d · 이미 발송됨/한도 초과 %d · 실패 %d%s" % (
        sent, skipped, duplicate, failed, (" · 오래된 로그 정리 %d" % removed) if removed else ""
    ))
    return sent


# ---------------------------------------------------------------------------
# 자체 검사 (--self-test): Firebase 없이 알림 규칙을 검증
# ---------------------------------------------------------------------------


def run_self_test() -> int:
    global FAILURES
    FAILURES = 0

    def check(name: str, actual: Any, expected: Any) -> None:
        global FAILURES
        if actual == expected:
            print("  ✓ %s" % name)
        else:
            FAILURES += 1
            print("  ✗ %s\n      실제: %r\n      기대: %r" % (name, actual, expected))

    print("== send_notifications.py 자체 검사 ==")

    thu = {"id": "2027-01-07", "date": "2027-01-07", "dayType": "thursday", "startTime": "19:30", "arrivalTime": "19:00",
           "mic1": "이의준", "mic2": "한대교", "audio": "이학남", "video": "강현석"}
    sun = {"id": "2027-01-10", "date": "2027-01-10", "dayType": "sunday", "startTime": "13:00", "arrivalTime": "12:30",
           "mic1": "강현석", "mic2": "한대교", "audio": "이학남", "video": "강현석"}

    # 1) 기본 설정(하루 전 저녁 · 3시간 전 · 1시간 전 · 도착 30분 전) 오디오 담당
    trig = triggers_for(thu, ["audio"], DEFAULT_NOTIFY)
    check("목요일 오디오 트리거 시각", [t["at"].strftime("%m-%d %H:%M") for t in trig], ["01-06 20:00", "01-07 16:30", "01-07 18:30"])
    check("목요일 오디오 트리거 종류", [t["types"] for t in trig], [["dayBeforeEvening"], ["hours3"], ["hours1", "arrival30"]])
    check("같은 시각(18:30) 합침", len([t for t in trig if t["at"].strftime("%H:%M") == "18:30"]), 1)

    # 2) 이동 마이크 담당은 도착 30분 전 알림 없음
    trig_mic = triggers_for(thu, ["mic1"], DEFAULT_NOTIFY)
    check("이동 마이크는 도착 30분 전 없음", [t["types"] for t in trig_mic], [["dayBeforeEvening"], ["hours3"], ["hours1"]])

    # 3) 일요일 13:00 오디오: 24시간 전(토 13:00), 하루 전 저녁(토 20:00), 3시간 전(10:00), 1시간 전 + 도착 30분 전(12:00)
    all_on = {k: True for k in NOTIFY_ORDER}
    trig_sun = triggers_for(sun, ["audio"], all_on)
    check("일요일 오디오 전체 트리거", [t["at"].strftime("%m-%d %H:%M") for t in trig_sun], ["01-09 13:00", "01-09 20:00", "01-10 10:00", "01-10 11:00", "01-10 12:00"])
    check("일요일 12:00 합침", [t["types"] for t in trig_sun][-1], ["hours1", "arrival30"])

    # 4) 메시지 문구
    m1 = build_message(thu, ["audio"], ["hours3"], "이학남", trig[1]["at"])
    check("3시간 전 제목", m1["title"], "[임명] 오늘 오후 7:30 집회 · 오디오")
    check("3시간 전 본문", m1["body"], "이학남 — 회중 앰프 오디오 담당입니다. 오후 7:00까지 도착해 주세요. (집회 시작 30분 전)")
    m2 = build_message(thu, ["audio"], ["dayBeforeEvening"], "이학남", trig[0]["at"])
    check("하루 전 저녁 제목", m2["title"], "[임명] 내일 오후 7:30 집회 · 오디오")
    m3 = build_message(thu, ["mic2"], ["hours1"], "한대교", thu and dt.datetime(2027, 1, 7, 18, 30, tzinfo=KST))
    check("이동 마이크 본문", m3["body"], "한대교 — 이동 마이크 2 담당입니다. 오후 7:30 집회 시작입니다.")
    m4 = build_message(sun, ["video"], ["dayBeforeSame"], "강현석", trig_sun[0]["at"])
    check("24시간 전 제목(토요일→일요일)", m4["title"], "[임명] 내일 오후 1:00 집회 · 비디오")
    check("24시간 전 본문", m4["body"], "강현석 — 회중 앰프 비디오 담당입니다. 오후 12:30까지 도착해 주세요. (집회 시작 30분 전)")
    m5 = build_message(thu, ["audio", "mic1"], ["hours3"], "이학남", trig[1]["at"])
    check("두 임명 합친 본문", m5["body"], "이학남 — 회중 앰프 오디오 담당입니다. 오후 7:00까지 도착해 주세요. (집회 시작 30분 전) 이동 마이크 1 담당입니다. 오후 7:30 집회 시작입니다.")

    # 5) 중복 방지 키
    check("키 형식(하루 전 저녁)", trigger_key(thu, "이학남", trig[0]["at"]), "2027-01-07__이학남__0106-2000")
    check("키 형식(합친 18:30)", trigger_key(thu, "이학남", trig[2]["at"]), "2027-01-07__이학남__0107-1830")

    # 6) 발송 창(window) 경계: 예정 시각 ~ +허용 지연(분) 안에서만
    users = {
        "이학남": {"name": "이학남", "status": "approved", "notify": dict(DEFAULT_NOTIFY), "fcmTokens": []},
        "강현석": {"name": "강현석", "status": "approved", "notify": dict(DEFAULT_NOTIFY), "fcmTokens": []},
        "대기자": {"name": "대기자", "status": "pending", "notify": dict(DEFAULT_NOTIFY), "fcmTokens": []},
    }
    assignments = [thu, {**sun, "mic1": "대기자"}]
    t_3h = dt.datetime(2027, 1, 7, 16, 30, tzinfo=KST)
    # 1/7 16:30(3시간 전)에는 이학남(오디오) · 강현석(비디오) 두 사람이 대상
    check("정확히 예정 시각 → 발송(2명)", sorted(d["name"] for d in collect_due(assignments, users, t_3h, 60)), ["강현석", "이학남"])
    check("예정 9분 뒤 → 발송(2명)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=9), 60)), 2)
    check("예정 60분 정각 → 발송(2명)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=60), 60)), 2)
    check("예정 60분 1초 → 지남(건너뜀)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=60, seconds=1), 60)), 0)
    check("예정 1초 전 → 아직 아님", len(collect_due(assignments, users, t_3h - dt.timedelta(seconds=1), 60)), 0)

    # 18:30(1시간 전 · 도착 30분 전) 에는 승인된 대상이 이학남(오디오 합친 알림) · 강현석(비디오 합친 알림) 두 명
    t_1830 = dt.datetime(2027, 1, 7, 18, 30, tzinfo=KST)
    due_1830 = collect_due(assignments, users, t_1830, 60)
    check("18:30 대상", sorted(d["name"] for d in due_1830), ["강현석", "이학남"])
    by_name_1830 = {d["name"]: d for d in due_1830}
    check("18:30 이학남 = 1시간 전 + 도착 30분 전 합친 알림", by_name_1830["이학남"]["types"], ["hours1", "arrival30"])
    check("18:30 이학남 제목", by_name_1830["이학남"]["message"]["title"], "[임명] 오늘 오후 7:30 집회 · 오디오")
    check("18:30 강현석 = 비디오만", by_name_1830["강현석"]["duties"], ["video"])

    # 같은 집회에서 두 임명을 받은 사람(1/10 강현석: 이동 마이크 1 + 비디오)은 알림 하나로 합칩니다.
    t_12 = dt.datetime(2027, 1, 10, 12, 0, tzinfo=KST)  # 13:00 집회 → 1시간 전 · 도착 30분 전 같은 시각
    due_12 = collect_due([thu, sun], users, t_12, 60)
    by_name_12 = {d["name"]: d for d in due_12}
    check("12:00 대상", sorted(by_name_12.keys()), ["강현석", "이학남"])
    check("두 임명 합친 알림", by_name_12["강현석"]["duties"], ["mic1", "video"])
    check("두 임명 합친 제목", by_name_12["강현석"]["message"]["title"], "[임명] 오늘 오후 1:00 집회 · 이동 마이크 1·비디오")
    check("두 임명 합친 본문", by_name_12["강현석"]["message"]["body"], "강현석 — 회중 앰프 비디오 담당입니다. 오후 12:30까지 도착해 주세요. (집회 시작 30분 전) 이동 마이크 1 담당입니다. 오후 1:00 집회 시작입니다.")
    check("12:00 이학남 합친 종류", by_name_12["이학남"]["types"], ["hours1", "arrival30"])

    # 7) 승인 안 된 사람은 대상에서 빠짐 (일요일 3시간 전 = 10:00, 강현석 비디오 + 이학남 오디오)
    t_10 = dt.datetime(2027, 1, 10, 10, 0, tzinfo=KST)
    due = collect_due(assignments, users, t_10, 60)
    check("승인 사용자만 대상", sorted(d["name"] for d in due), ["강현석", "이학남"])
    check("승인 대기자 제외", [d["name"] for d in due if d["name"] == "대기자"], [])

    # 8) 설정 꺼진 항목은 발송 안 함
    off = {k: False for k in NOTIFY_ORDER}
    check("모든 설정 꺼짐 → 트리거 없음", triggers_for(thu, ["audio"], off), [])

    print("\n결과: %s" % ("모두 통과" if FAILURES == 0 else "%d개 실패" % FAILURES))
    return 0 if FAILURES == 0 else 1


FAILURES = 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="앰프/마이크 임명 — 예약 푸시 발송기")
    parser.add_argument("--dry-run", action="store_true", help="실제 발송 없이 대상만 출력")
    parser.add_argument("--now", default=None, help="기준 시각(KST) 'YYYY-MM-DD HH:MM' (기본: 지금)")
    parser.add_argument("--grace-minutes", type=int, default=GRACE_MINUTES_DEFAULT, help="예정 시각이 지난 뒤 허용할 지연(분)")
    parser.add_argument("--cleanup-days", type=int, default=90, help="이 기간보다 오래된 발송 로그 삭제 (0이면 안 함)")
    parser.add_argument("--self-test", action="store_true", help="Firebase 없이 알림 규칙 자체 검사")
    parser.add_argument("--verbose", action="store_true", help="대상 목록을 자세히 출력")
    args = parser.parse_args(argv)

    if args.self_test:
        return run_self_test()

    dry_run = bool(args.dry_run or (os.environ.get("DRY_RUN") or "").strip() in ("1", "true", "TRUE", "yes"))
    now = parse_now(args.now)
    try:
        run(dry_run=dry_run, now=now, grace_minutes=args.grace_minutes, cleanup_days=args.cleanup_days, verbose=args.verbose)
    except SystemExit as exc:
        print("오류: %s" % exc, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
