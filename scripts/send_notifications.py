#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
앰프/마이크 임명 — 예약 푸시 발송기 (send_notifications.py)
===============================================================================
역할
  Firestore에서 임명표(assignments) · 승인된 사용자(users) · FCM 토큰 · 알림 설정을 읽어,
  지금 시각(한국 시간 KST) 기준으로 "보낼 때가 된" 알림을 골라 FCM(Web Push)으로 보내고
  sentLogs 에 기록합니다. 같은 알림은 한 번만 발송합니다(문서 ID = 중복 방지 키).
  ▶ 승인 대기(users.status == "pending") 중인 신규 등록 요청이 있으면,
    모든 관리자(role == "admin" · status == "approved" · fcmTokens 보유)의 기기로
    "새 등록 승인 요청" 알림을 보냅니다. 같은 요청은 한 번만 알립니다
    (sentLogs 문서 ID = pending__{이름}__{createdAt}).
  ▶ v2.0.0: Help 요청(helpRequests.status == "open")이 있으면,
    그 날짜에 오디오/비디오/이동 마이크 1·2 중 하나라도 임명이 있는 사람을 모두 제외하고,
    승인된 사용자 중 당일 임명이 없고 요청자 본인도 아닌 사람의 기기로
    "[Help] {M/D (요일)} {역할}" · "{요청자} · {사유}할 동안 대신해줄 형제가 필요합니다." 알림을 보냅니다.
    (sentLogs 문서 ID = help__{helpRequest 문서 ID} — 한 번만 발송)
    알림을 누르면 앱이 열리며 ?tab=my&helpId={문서 ID} 로 수락/거부 응답 모달이 뜹니다. (v2.1.0)
    관리자가 Help 요청 기능을 끄면(config/app.helpRequestEnabled == false) 발송을 건너뜁니다.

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
  · 같은 사람에게 같은 시각에 겹치는 알림(예: 시작 20:00 집회의 '하루 전 저녁 8시'와 '24시간 전')은
    하나로 합쳐서 보냅니다.
  · 예정 시각이 지난 뒤 GRACE_MINUTES(기본 120분) 안에 실행된 경우에만 발송합니다.
    (GitHub Actions 무료 cron 은 몇 분~십수 분 늦게 실행될 수 있어서 여유를 둡니다.)

승인 대기(관리자) 알림 규칙
  · users 에서 status == "pending" 인 사람을 찾아, 관리자 기기로 FCM 알림을 보냅니다.
  · 아직 알리지 않은 요청만 보냅니다. 처리되기 전까지 10분마다 같은 알림이 반복되지 않으며,
    거절·삭제 뒤 그 사람이 다시 요청하면 createdAt 이 달라 새로 알립니다.
  · 보낼 관리자 기기(fcmTokens)가 하나도 없으면 발송 없이 skipped 로그만 남깁니다.
  · --dry-run 이면 FCM 전송·sentLogs 쓰기 없이 출력만 합니다.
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
GRACE_MINUTES_DEFAULT = 120
MAX_ATTEMPTS = 3
DUTY_KEYS = ("mic1", "mic2", "audio", "video")
DUTY_LABELS = {
    "mic1": "이동 마이크 1",
    "mic2": "이동 마이크 2",
    "audio": "오디오",
    "video": "비디오",
}
NOTIFY_ORDER = ("dayBeforeEvening", "dayBeforeSame", "hours3", "hours2", "hours1")
DEFAULT_NOTIFY = {
    "dayBeforeEvening": True,
    "dayBeforeSame": False,
    "hours3": True,
    "hours2": False,
    "hours1": False,
}
AV_DUTIES = ("audio", "video")

# v2.0.0: Help 요청 — 앱(public/app.js)의 사유 목록과 같은 값
HELP_WEEKDAY_REASONS = ("사회", "기도", "10분 연설", "영보찾", "성경 낭독", "실연", "프로", "회중성서연구")
HELP_WEEKEND_REASONS = ("공강", "파사", "낭독", "기도")
HELP_UPCOMING_REASONS = ("외부 강연", "병가", "졸업식", "기타")
HELP_URL = "./?tab=my"
HELP_KOREAN_DOW = ("월", "화", "수", "목", "금", "토", "일")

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


def triggers_for(
    assignment: Dict[str, Any], duties: List[str], settings: Any
) -> List[Dict[str, Any]]:
    """
    한 사람 · 한 집회에 대해 알림이 나갈 시각 목록.
    반환: [{'at': datetime(KST), 'types': ['hours1']}, ...] (시각 오름차순, 같은 시각은 합침)
    """
    st = normalize_settings(settings)
    day = parse_date(assignment["date"])
    start = kst_datetime(day, assignment["startTime"])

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
    av_keys = [k for k in duties if k in AV_DUTIES]
    mic_keys = [k for k in duties if k in ("mic1", "mic2")]

    parts: List[str] = []
    if av_keys:
        parts.append(
            "집회 %s 담당입니다."
            % ("·".join(DUTY_LABELS[k] for k in av_keys),)
        )
    if mic_keys:
        parts.append(
            "%s 담당입니다."
            % ("·".join(DUTY_LABELS[k] for k in mic_keys),)
        )
    rel = fmt_relative_day(at, day)
    body = "%s — %s %s" % (name, rel, " ".join(parts))
    duty_title = "·".join(DUTY_LABELS[k] for k in duties)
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


def build_data_payload(item: Dict[str, Any]) -> Dict[str, str]:
    """FCM data 페이로드. 임명 알림은 예전과 똑같고, message 에 type 이 있는 알림(pending_user)만 type 을 더합니다."""
    msg = item["message"]
    payload = {
        "title": msg["title"],
        "body": msg["body"],
        "url": msg["url"],
        "tag": msg["tag"],
        "date": msg.get("date", ""),
        "name": msg.get("name", ""),
        "duties": msg.get("duties", ""),
        "types": msg.get("types", ""),
        "key": item["key"],
    }
    if msg.get("type"):
        payload["type"] = msg["type"]
    return payload


# ---------------------------------------------------------------------------
# 승인 대기(pending) → 관리자 알림
# ---------------------------------------------------------------------------

PENDING_TITLE = "새 등록 승인 요청"
PENDING_URL = "./?tab=admin"   # 클릭하면 앱의 관리자 탭이 열립니다 (fcm_options.link = base_url + 이 경로)


def pending_user_name(user: Dict[str, Any]) -> str:
    return str(user.get("name") or "").strip()


def pending_stamp(user: Dict[str, Any]) -> str:
    """중복 방지 키에 넣을 createdAt 문자열. 없거나 이상하면 '0'."""
    value = user.get("createdAt")
    if value is None or isinstance(value, bool):
        return "0"
    if isinstance(value, (int, float)):
        return str(int(value)) if value else "0"
    text = str(value).strip()
    return text or "0"


def pending_sort_ms(user: Dict[str, Any]) -> int:
    value = user.get("createdAt")
    if value is None or isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return int(value)


def pending_user_key(user: Dict[str, Any]) -> str:
    """
    중복 방지 키 — sentLogs 문서 ID.
    예: pending__홍길동__1767261600000  (createdAt 이 없으면 끝이 __0)
    같은 요청이 처리되기 전에는 이 키가 이미 있어 다시 보내지 않고,
    거절·삭제 뒤 다시 요청하면 createdAt 이 달라져 새 키가 됩니다.
    """
    name = pending_user_name(user).replace("/", "_")
    return "pending__%s__%s" % (name, pending_stamp(user))


def build_pending_message(user: Dict[str, Any]) -> Dict[str, Any]:
    """관리자에게 보낼 승인 대기 알림 제목/본문/링크"""
    name = pending_user_name(user)
    return {
        "title": PENDING_TITLE,
        "body": "%s님이 등록 승인을 요청했습니다. 관리자 탭에서 확인해 주세요." % name,
        "url": PENDING_URL,
        "tag": "pending-%s-%s" % (name, pending_stamp(user)),
        "date": "",
        "name": name,
        "duties": "승인 대기",
        "types": "새 등록 요청",
        "type": "pending_user",
    }


def select_admin_recipients(users: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """알림 받을 관리자 — role == 'admin' 이고 status == 'approved' 이며 fcmTokens 가 있는 사람만."""
    out: List[Dict[str, Any]] = []
    for user in users:
        if not isinstance(user, dict):
            continue
        if user.get("role") != "admin" or user.get("status") != "approved":
            continue
        if not extract_tokens(user):
            continue
        out.append(user)
    out.sort(key=lambda u: (pending_user_name(u), str(u.get("_docId") or u.get("name") or "")))
    return out


def admin_device_list(admins: List[Dict[str, Any]]) -> List[Tuple[str, Dict[str, Any]]]:
    """[(토큰, 관리자)] — 관리자 여러 명의 기기를 토큰 중복 없이 펼칩니다. (무효 토큰을 주인에게 돌려주려고 짝으로 둠)"""
    pairs: List[Tuple[str, Dict[str, Any]]] = []
    seen = set()
    for admin in admins:
        for token in extract_tokens(admin):
            if token in seen:
                continue
            seen.add(token)
            pairs.append((token, admin))
    return pairs


def pending_log_decision(prev: Optional[Dict[str, Any]]) -> str:
    """이전 sentLogs 기록으로 판단: 'send'(로그 없음 · 재시도) 또는 'duplicate'(이미 알림 · 시도 한도 초과)."""
    if not prev:
        return "send"
    if prev.get("ok") is True:
        return "duplicate"
    try:
        attempts = int(prev.get("attempts") or 0)
    except (TypeError, ValueError):
        attempts = 0
    if attempts >= MAX_ATTEMPTS:
        return "duplicate"
    return "send"


def collect_pending_notifications(
    pending_users: List[Dict[str, Any]],
    existing_logs: Dict[str, Optional[Dict[str, Any]]],
) -> List[Dict[str, Any]]:
    """
    지금 알려야 할 승인 대기 건만 골라 알림 항목을 만듭니다. (순수 함수 — --self-test 에서 사용)
      · pending_users 가 없으면 []
      · 이미 알림을 보냈거나(ok=True) 시도 한도를 채운 키는 제외
      · 이름이 비어 있는 문서는 제외
    """
    items: List[Dict[str, Any]] = []
    for user in pending_users:
        if not isinstance(user, dict) or not pending_user_name(user):
            continue
        key = pending_user_key(user)
        prev = existing_logs.get(key)
        if pending_log_decision(prev) == "duplicate":
            continue
        items.append({
            "key": key,
            "user": user,
            "prev": prev or {},
            "message": build_pending_message(user),
        })
    items.sort(key=lambda item: (pending_sort_ms(item["user"]), item["key"]))
    return items


# ---------------------------------------------------------------------------
# v2.0.0: Help 요청 → 같은 날 임명이 없는 승인 사용자에게 자동 알림
# ---------------------------------------------------------------------------

def help_doc_id(req: Dict[str, Any]) -> str:
    if not isinstance(req, dict):
        return ""
    return str(req.get("id") or req.get("_docId") or "").strip()


def help_created_ms(req: Dict[str, Any]) -> int:
    value = (req or {}).get("createdAt")
    if value is None or isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, dt.datetime):
        return int(value.timestamp() * 1000)
    try:
        return int(float(str(value)))
    except (TypeError, ValueError):
        return 0


def help_notifications_enabled(config: Any) -> bool:
    """관리자가 Help 요청 기능을 꺼 두었는지(config/app.helpRequestEnabled == false). 없으면 켜짐."""
    if not isinstance(config, dict):
        return True
    return config.get("helpRequestEnabled") is not False


def help_is_weekend(date_str: str, day_type: str = "") -> bool:
    """주말 집회인지 — dayType 이 sat/sun(또는 토/일)이거나, 날짜의 요일이 토·일이면 주말."""
    dtp = str(day_type or "").strip().lower()
    if dtp in ("sat", "sun", "saturday", "sunday", "토", "일", "토요일", "일요일"):
        return True
    try:
        d = parse_date(date_str)
    except Exception:  # noqa: BLE001
        return False
    return d.weekday() >= 5


def help_reasons_for(date_str: str, day_type: str = "") -> List[str]:
    """히어로 카드 Help 요청 사유 — 주말이면 4개, 평일이면 8개."""
    return list(HELP_WEEKEND_REASONS if help_is_weekend(date_str, day_type) else HELP_WEEKDAY_REASONS)


def help_requester(req: Dict[str, Any]) -> str:
    return str((req or {}).get("requesterName") or "").strip()


def help_reason_text(req: Dict[str, Any]) -> str:
    reason = str((req or {}).get("reason") or "").strip()
    custom = str((req or {}).get("customReason") or "").strip()
    if reason == "기타" and custom:
        return "기타 (%s)" % custom
    return reason


def help_duty_label(req: Dict[str, Any]) -> str:
    label = str((req or {}).get("dutyLabel") or "").strip()
    if label:
        return label
    key = str((req or {}).get("dutyKey") or "").strip()
    return DUTY_LABELS.get(key, key)


def help_date_label(date_str: str) -> str:
    """'2027-01-07' -> '1/7 (목)'"""
    d = parse_date(date_str)
    return "%d/%d (%s)" % (d.month, d.day, HELP_KOREAN_DOW[d.weekday()])


def help_log_key(doc_id: str) -> str:
    """중복 방지 키 — sentLogs 문서 ID. 예: help__req1"""
    return "help__%s" % doc_id


def help_busy_names(assignments: List[Dict[str, Any]], date_str: str) -> set:
    """그 날짜에 audio/video/mic1/mic2 중 하나라도 임명이 있는 사람 이름 전부."""
    target = str(date_str or "")[:10]
    busy = set()
    for a in assignments or []:
        if not isinstance(a, dict):
            continue
        if str(a.get("date") or "")[:10] != target:
            continue
        for key in DUTY_KEYS:
            name = str(a.get(key) or "").strip()
            if name:
                busy.add(name)
    return busy


def select_help_recipients(
    req: Dict[str, Any],
    assignments: List[Dict[str, Any]],
    users: Any,
) -> List[Dict[str, Any]]:
    """알림 받을 사람 — 승인(approved) 중 당일 임명이 없고(not in busy) 요청자 본인도 아닌 사람."""
    date_str = str((req or {}).get("date") or "")[:10]
    requester = help_requester(req)
    busy = help_busy_names(assignments, date_str)
    pool = users.values() if isinstance(users, dict) else (users or [])
    out: List[Dict[str, Any]] = []
    for user in pool:
        if not isinstance(user, dict):
            continue
        if user.get("status") != "approved":
            continue
        name = str(user.get("name") or user.get("_docId") or "").strip()
        if not name or name in busy or name == requester:
            continue
        out.append(user)
    out.sort(key=lambda u: (str(u.get("name") or ""), str(u.get("_docId") or "")))
    return out


HELP_UNAVAILABLE_REASONS = ("대면 집회 참석 불가", "외부 강연", "병가", "졸업식", "기타")


def help_click_url(req: Dict[str, Any]) -> str:
    """Help 알림 클릭 링크 (v2.1.0) — 요청 문서 ID 가 있으면 ?helpId= 로 넘겨
    앱에서 수락/거부 응답 모달을 바로 엽니다. 문서 ID 가 없으면 ./?tab=my."""
    doc_id = help_doc_id(req)
    if doc_id:
        return "%s&helpId=%s" % (HELP_URL, urllib.parse.quote(doc_id, safe=""))
    return HELP_URL


def build_help_message(req: Dict[str, Any]) -> Dict[str, Any]:
    """Help 요청 알림 제목/본문/링크 — 집회 부분 사유 vs 참석 불가 사유 문구 분리"""
    requester = help_requester(req)
    date_label = help_date_label(req.get("date"))
    duty_label = help_duty_label(req)
    raw_reason = str((req or {}).get("reason") or "").strip()
    reason_text = help_reason_text(req)
    doc_id = help_doc_id(req)
    if raw_reason in HELP_UNAVAILABLE_REASONS:
        body = "%s · %s / 당일 교대가 필요합니다." % (requester, reason_text)
    else:
        body = "%s · %s할 동안 대신해줄 형제가 필요합니다." % (requester, reason_text)
    return {
        "title": "[Help] %s %s" % (date_label, duty_label),
        "body": body,
        "url": help_click_url(req),
        "tag": "help-%s" % (doc_id or "request"),
        "date": str(req.get("date") or ""),
        "name": requester,
        "duties": "Help 요청 · %s" % duty_label,
        "types": reason_text,
        "type": "help_request",
    }


def collect_help_notifications(
    requests: List[Dict[str, Any]],
    assignments: List[Dict[str, Any]],
    users: Any,
    existing_logs: Dict[str, Optional[Dict[str, Any]]],
) -> List[Dict[str, Any]]:
    """지금 알려야 할 Help 요청만 골라 알림 항목을 만듭니다. (순수 함수 — --self-test 에서 사용)"""
    items: List[Dict[str, Any]] = []
    for req in requests or []:
        if not isinstance(req, dict):
            continue
        if req.get("status") != "open":
            continue
        doc_id = help_doc_id(req)
        if not doc_id:
            continue
        requester = help_requester(req)
        date_str = str(req.get("date") or "")
        reason = str(req.get("reason") or "").strip()
        if not requester or not date_str or not reason:
            continue
        try:
            parse_date(date_str)
        except Exception:  # noqa: BLE001
            continue
        key = help_log_key(doc_id)
        prev = (existing_logs or {}).get(key)
        if pending_log_decision(prev) == "duplicate":
            continue
        recipients = select_help_recipients(req, assignments, users)
        items.append({
            "key": key,
            "request": req,
            "prev": prev or {},
            "recipients": recipients,
            "devices": admin_device_list(recipients),
            "message": build_help_message(req),
        })
    items.sort(key=lambda item: (help_created_ms(item["request"]), item["key"]))
    return items


def load_config(db) -> Dict[str, Any]:
    """config/app 문서 (helpRequestEnabled · helpTriggerUrl 등). 없으면 {}."""
    try:
        snap = db.collection("config").document("app").get()
        if getattr(snap, "exists", False):
            data = snap.to_dict() or {}
            if isinstance(data, dict):
                return data
    except Exception as exc:  # noqa: BLE001
        print("  ! 설정 읽기 실패: %s" % exc)
    return {}


def load_help_requests(db) -> List[Dict[str, Any]]:
    """status == 'open' 인 Help 요청 목록 (오래된 순)."""
    items: List[Dict[str, Any]] = []
    try:
        for doc in db.collection("helpRequests").where("status", "==", "open").stream():
            data = doc.to_dict() or {}
            data["id"] = doc.id
            if data.get("status") != "open":
                continue
            items.append(data)
    except Exception as exc:  # noqa: BLE001
        print("  ! Help 요청 읽기 실패: %s" % exc)
    items.sort(key=lambda r: (help_created_ms(r), help_doc_id(r)))
    return items


def process_help_request_notifications(
    db,
    messaging,
    requests: List[Dict[str, Any]],
    assignments: List[Dict[str, Any]],
    users: Any,
    base_url: Optional[str],
    now: dt.datetime,
    dry_run: bool = False,
    verbose: bool = False,
    enabled: bool = True,
) -> Dict[str, int]:
    """
    Help 요청을 그 날짜에 임명이 없는 승인 사용자들의 기기로 알립니다.
      · 중복 방지 키 = sentLogs 문서 ID help__{helpRequests 문서 ID}
      · 이미 보냈거나(ok=True) 시도 한도를 채운 요청은 건너뜁니다(중복).
      · 대상자가 없거나 대상자 모두 알림 기기가 없으면 skipped 로그만 남깁니다.
      · enabled=False(config/app.helpRequestEnabled == false)이면 아무것도 보내지 않습니다.
      · 성공하면 helpRequests 문서에 notifiedAt 을 기록합니다.
    반환: {'requests', 'sent', 'skipped', 'duplicate', 'failed'}
    """
    counts = {"requests": 0, "sent": 0, "skipped": 0, "duplicate": 0, "failed": 0}
    open_requests = [r for r in (requests or []) if isinstance(r, dict) and r.get("status") == "open"]
    counts["requests"] = len(open_requests)
    if not enabled:
        print("Help 요청 기능이 꺼져 있음 — 알림을 보내지 않습니다.")
        return counts
    if not open_requests:
        print("Help 요청 없음 — 보낼 알림이 없습니다.")
        return counts

    print("Help 요청 %d건" % len(open_requests))

    existing_logs: Dict[str, Optional[Dict[str, Any]]] = {}
    unreadable = set()
    for req in open_requests:
        doc_id = help_doc_id(req)
        if not doc_id:
            continue
        key = help_log_key(doc_id)
        if key in existing_logs or key in unreadable:
            continue
        try:
            snap = db.collection("sentLogs").document(key).get()
        except Exception as exc:  # noqa: BLE001
            print("  ! sentLogs 읽기 실패 (%s): %s" % (key, exc))
            unreadable.add(key)
            continue
        existing_logs[key] = (snap.to_dict() or {}) if snap.exists else None

    checkable = [r for r in open_requests if help_doc_id(r) and help_log_key(help_doc_id(r)) not in unreadable]
    valid = [r for r in checkable if help_requester(r) and r.get("date") and str(r.get("reason") or "").strip()]
    items = collect_help_notifications(checkable, assignments, users, existing_logs)
    counts["duplicate"] = max(0, len(valid) - len(items))

    if verbose:
        for item in items:
            print("  · %s | %s" % (item["key"], item["message"]["body"]))

    for item in items:
        key = item["key"]
        req = item["request"]
        msg = item["message"]
        prev = item["prev"] or {}
        recipients = item["recipients"]
        devices = item["devices"]
        tokens = [token for token, _ in devices]
        try:
            prev_attempts = int(prev.get("attempts") or 0)
        except (TypeError, ValueError):
            prev_attempts = 0
        sent_ms = int(now.timestamp() * 1000)
        requester = help_requester(req)
        doc_id = help_doc_id(req)

        base_doc: Dict[str, Any] = {
            "key": key,
            "kind": "help",
            "date": str(req.get("date") or ""),
            "name": requester,
            "requesterName": requester,
            "dutyKey": str(req.get("dutyKey") or ""),
            "dutyLabel": help_duty_label(req),
            "reason": str(req.get("reason") or ""),
            "customReason": str(req.get("customReason") or ""),
            "source": str(req.get("source") or ""),
            "helpRequestId": doc_id,
            "duties": msg["duties"],
            "types": msg["types"],
            "title": msg["title"],
            "body": msg["body"],
            "sentAtMs": sent_ms,
            "sentAtIso": now.isoformat(),
        }

        if not recipients:
            print("  - 건너뜀 %s — 그 날짜에 임명이 없는 승인 사용자가 없음" % key)
            counts["skipped"] += 1
            if not dry_run:
                try:
                    db.collection("sentLogs").document(key).set(dict(
                        base_doc, ok=False, status="skipped", reason="대상자 없음",
                        attempts=MAX_ATTEMPTS, tokenCount=0, successCount=0, failureCount=0,
                    ))
                except Exception as exc:  # noqa: BLE001
                    print("    ! 기록 실패: %s" % exc)
            continue

        if not tokens:
            print("  - 건너뜀 %s — 대상자 %d명 중 알림 기기 없음" % (key, len(recipients)))
            counts["skipped"] += 1
            if not dry_run:
                try:
                    db.collection("sentLogs").document(key).set(dict(
                        base_doc, ok=False, status="skipped", reason="알림 기기 없음",
                        attempts=MAX_ATTEMPTS, tokenCount=0, successCount=0, failureCount=0,
                    ))
                except Exception as exc:  # noqa: BLE001
                    print("    ! 기록 실패: %s" % exc)
            continue

        if dry_run:
            print("  * [dry-run] %s | 대상 %d명 · 기기 %d대\n      %s\n      %s" % (
                key, len(recipients), len(tokens), msg["title"], msg["body"]))
            counts["sent"] += 1
            continue

        ok_count, invalid_tokens, errors, message_ids = push_to_tokens(messaging, tokens, item, base_url)
        ok = ok_count > 0
        attempts = prev_attempts + 1
        if ok:
            counts["sent"] += 1
            print("  ✓ Help 요청 알림 발송 %s | %s | 대상 %d명 · 기기 %d/%d대" % (
                key, msg["body"], len(recipients), ok_count, len(tokens)))
        else:
            counts["failed"] += 1
            print("  ✗ Help 요청 알림 실패 %s | %s | %d대 모두 실패: %s" % (
                key, msg["body"], len(tokens), "; ".join(errors[:2])))

        try:
            db.collection("sentLogs").document(key).set(dict(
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

        if ok:
            try:
                db.collection("helpRequests").document(doc_id).update({"notifiedAt": sent_ms})
            except Exception as exc:  # noqa: BLE001
                print("    ! notifiedAt 기록 실패: %s" % exc)

        if invalid_tokens:
            bad = set(invalid_tokens)
            bad_by_user: Dict[int, Tuple[Dict[str, Any], List[str]]] = {}
            for token, user in devices:
                if token not in bad:
                    continue
                slot = bad_by_user.get(id(user))
                if slot is None:
                    slot = (user, [])
                    bad_by_user[id(user)] = slot
                slot[1].append(token)
            for user, user_bad in bad_by_user.values():
                remove_tokens(db, user, user_bad)
            print("    · Help 요청 대상 무효 토큰 %d개를 사용자 문서에서 정리했습니다." % len(invalid_tokens))

    print("Help 요청 알림: 발송 %d · 건너뜀 %d · 이미 발송/한도 초과 %d · 실패 %d" % (
        counts["sent"], counts["skipped"], counts["duplicate"], counts["failed"]))
    return counts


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


def load_pending_users(db) -> List[Dict[str, Any]]:
    """승인 대기(status == 'pending') 중인 사용자 목록 (오래 기다린 순)."""
    items: List[Dict[str, Any]] = []
    for doc in db.collection("users").where("status", "==", "pending").stream():
        data = doc.to_dict() or {}
        data["_docId"] = doc.id
        if data.get("status") != "pending":
            continue
        # users 문서 ID 가 곧 이름이지만, name 이 비어 있으면 문서 ID 로 채웁니다.
        if not (data.get("name") or "").strip() and doc.id:
            data["name"] = doc.id
        items.append(data)
    items.sort(key=lambda u: (pending_sort_ms(u), pending_user_key(u)))
    return items


# ---------------------------------------------------------------------------
# 발송
# ---------------------------------------------------------------------------


def push_to_tokens(messaging, tokens: List[str], item: Dict[str, Any], base_url: Optional[str]):
    """FCM 으로 각 기기에 발송. (성공 수, 무효 토큰 목록, 오류 메시지 목록, 메시지 ID 목록) 반환."""
    msg = item["message"]
    link = absolute_link(base_url, msg["url"])
    icon_url = absolute_link(base_url, "icons/icon-192.png")

    data_payload = build_data_payload(item)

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
            # 웹 messaging.getToken() 값은 Firebase Installation ID(fid)가 아닌 FCM registration token 이므로 token 으로 보낸다.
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


def process_pending(
    db,
    messaging,
    pending_users: List[Dict[str, Any]],
    users: Dict[str, Dict[str, Any]],
    base_url: Optional[str],
    now: dt.datetime,
    dry_run: bool = False,
    verbose: bool = False,
) -> Dict[str, int]:
    """
    승인 대기(pending) 중인 신규 등록 요청을 모든 관리자 기기로 알립니다.
      · 대기자마다 알림 1건 (중복 방지 키 = sentLogs 문서 ID pending__{이름}__{createdAt})
      · 이미 알림을 보냈거나(ok=True) 시도 한도를 채운 대기자는 건너뜁니다(중복).
      · 관리자 기기(fcmTokens)가 하나도 없으면 발송 없이 skipped 로그만 남깁니다.
      · dry_run 이면 FCM 전송·sentLogs 쓰기 없이 로그만 출력합니다.
    반환: {'pending', 'sent', 'skipped', 'duplicate', 'failed'}
    """
    counts = {"pending": len(pending_users), "sent": 0, "skipped": 0, "duplicate": 0, "failed": 0}
    if not pending_users:
        print("승인 대기 없음 — 관리자에게 보낼 알림이 없습니다.")
        return counts

    admins = select_admin_recipients(list(users.values()))
    devices = admin_device_list(admins)
    tokens = [token for token, _ in devices]
    named = [u for u in pending_users if pending_user_name(u)]
    print("승인 대기 %d명 · 알림 받을 관리자 %d명(%s) · 관리자 기기 %d대" % (
        len(pending_users), len(admins),
        ", ".join(pending_user_name(a) for a in admins) or "없음", len(tokens),
    ))
    if verbose:
        for user in named:
            print("  · %s | %s" % (pending_user_key(user), pending_user_name(user)))

    # 대기자별 이전 발송 기록 읽기 (문서 ID = 중복 방지 키)
    existing_logs: Dict[str, Optional[Dict[str, Any]]] = {}
    unreadable = set()
    for user in named:
        key = pending_user_key(user)
        if key in existing_logs or key in unreadable:
            continue
        try:
            snap = db.collection("sentLogs").document(key).get()
        except Exception as exc:  # noqa: BLE001
            print("  ! sentLogs 읽기 실패 (%s): %s" % (key, exc))
            unreadable.add(key)  # 이번에는 보내지 않고 다음 실행에서 다시 확인
            continue
        existing_logs[key] = (snap.to_dict() or {}) if snap.exists else None

    checkable = [u for u in named if pending_user_key(u) not in unreadable]
    items = collect_pending_notifications(checkable, existing_logs)
    counts["duplicate"] = len(checkable) - len(items)

    for item in items:
        key = item["key"]
        user = item["user"]
        msg = item["message"]
        prev = item["prev"] or {}
        try:
            prev_attempts = int(prev.get("attempts") or 0)
        except (TypeError, ValueError):
            prev_attempts = 0

        base_doc: Dict[str, Any] = {
            "key": key,
            "kind": "pending",
            "date": "",
            "name": msg["name"],
            "duties": msg["duties"],
            "types": msg["types"],
            "title": msg["title"],
            "body": msg["body"],
            "pendingName": msg["name"],
            "pendingCreatedAt": user.get("createdAt"),
            "sentAtMs": int(now.timestamp() * 1000),
            "sentAtIso": now.isoformat(),
        }

        if not tokens:
            print("  - 건너뜀 %s — 관리자 알림 기기(fcmTokens)가 없음" % key)
            counts["skipped"] += 1
            if not dry_run:
                try:
                    db.collection("sentLogs").document(key).set(dict(
                        base_doc, ok=False, status="skipped", reason="관리자 알림 기기 없음",
                        attempts=MAX_ATTEMPTS, tokenCount=0, successCount=0, failureCount=0,
                    ))
                except Exception as exc:  # noqa: BLE001
                    print("    ! 기록 실패: %s" % exc)
            continue

        if dry_run:
            print("  * [dry-run] %s | %s | 관리자 %d명 기기 %d대\n      %s\n      %s" % (
                key, msg["name"], len(admins), len(tokens), msg["title"], msg["body"]))
            counts["sent"] += 1
            continue

        ok_count, invalid_tokens, errors, message_ids = push_to_tokens(messaging, tokens, item, base_url)
        ok = ok_count > 0
        attempts = prev_attempts + 1
        if ok:
            counts["sent"] += 1
            print("  ✓ 승인 대기 알림 발송 %s | %s | 기기 %d/%d대" % (key, msg["name"], ok_count, len(tokens)))
        else:
            counts["failed"] += 1
            print("  ✗ 승인 대기 알림 실패 %s | %s | %d대 모두 실패: %s" % (
                key, msg["name"], len(tokens), "; ".join(errors[:2])))

        try:
            db.collection("sentLogs").document(key).set(dict(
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
            bad = set(invalid_tokens)
            bad_by_admin: Dict[int, Tuple[Dict[str, Any], List[str]]] = {}
            for token, admin in devices:
                if token not in bad:
                    continue
                slot = bad_by_admin.get(id(admin))
                if slot is None:
                    slot = (admin, [])
                    bad_by_admin[id(admin)] = slot
                slot[1].append(token)
            for admin, admin_bad in bad_by_admin.values():
                remove_tokens(db, admin, admin_bad)
            print("    · 관리자 무효 토큰 %d개를 사용자 문서에서 정리했습니다." % len(invalid_tokens))

    print("승인 대기 알림: 발송 %d · 건너뜀 %d · 이미 알림/한도 초과 %d · 실패 %d" % (
        counts["sent"], counts["skipped"], counts["duplicate"], counts["failed"]))
    return counts


def run(
    dry_run: bool = False,
    now: Optional[dt.datetime] = None,
    grace_minutes: int = GRACE_MINUTES_DEFAULT,
    cleanup_days: int = 90,
    verbose: bool = False,
) -> int:
    """한 번 실행. 반환값: 발송(또는 dry-run 대상) 건수 (임명 + 승인 대기)."""
    now = now or kst_now()
    db, messaging, project_id = init_firebase()
    base_url = resolve_base_url(project_id)

    print("== 앰프/마이크 임명 발송기 ==")
    print("시각(KST): %s | 허용 지연: %d분 | 프로젝트: %s | 주소: %s%s" % (
        now.strftime("%Y-%m-%d %H:%M:%S"), grace_minutes, project_id or "?", base_url or "(미정)", " | DRY-RUN" if dry_run else ""
    ))

    assignments = load_assignments(db)
    users = load_users(db)
    pending_users = load_pending_users(db)
    config = load_config(db)
    help_enabled = help_notifications_enabled(config)
    help_requests = load_help_requests(db) if help_enabled else []
    due = collect_due(assignments, users, now, grace_minutes)
    print("임명표 %d개 · 승인 사용자 %d명 · 지금 보낼 알림 %d건 · 승인 대기 %d명 · Help 요청 %d건(%s)" % (
        len(assignments), len(users), len(due), len(pending_users), len(help_requests), "켜짐" if help_enabled else "꺼짐"))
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

    print("")
    print("== 승인 대기(관리자) 알림 ==")
    pending_counts = process_pending(
        db, messaging, pending_users, users, base_url, now, dry_run=dry_run, verbose=verbose
    )

    print("")
    print("== Help 요청 알림 ==")
    help_counts = process_help_request_notifications(
        db, messaging, help_requests, assignments, users, base_url, now,
        dry_run=dry_run, verbose=verbose, enabled=help_enabled,
    )

    removed = 0
    if not dry_run and cleanup_days > 0:
        removed = cleanup_old_logs(db, now, cleanup_days)

    print("완료: 발송 %d · 건너뜀 %d · 이미 발송됨/한도 초과 %d · 실패 %d%s" % (
        sent, skipped, duplicate, failed, (" · 오래된 로그 정리 %d" % removed) if removed else ""
    ))
    return sent + pending_counts["sent"] + help_counts["sent"]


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

    # 1) 기본 설정(하루 전 저녁 · 3시간 전) 오디오 담당
    trig = triggers_for(thu, ["audio"], DEFAULT_NOTIFY)
    check("목요일 오디오 트리거 시각", [t["at"].strftime("%m-%d %H:%M") for t in trig], ["01-06 20:00", "01-07 16:30"])
    check("목요일 오디오 트리거 종류", [t["types"] for t in trig], [["dayBeforeEvening"], ["hours3"]])
    check("기본 설정엔 18:30 없음", len([t for t in trig if t["at"].strftime("%H:%M") == "18:30"]), 0)

    # 2) 이동 마이크 담당도 기본 2개 동일
    trig_mic = triggers_for(thu, ["mic1"], DEFAULT_NOTIFY)
    check("이동 마이크 기본 2개", [t["types"] for t in trig_mic], [["dayBeforeEvening"], ["hours3"]])

    # 3) 일요일 13:00 오디오: 24시간 전(토 13:00), 하루 전 저녁(토 20:00), 3시간 전(10:00), 2시간 전(11:00), 1시간 전(12:00)
    all_on = {k: True for k in NOTIFY_ORDER}
    trig_sun = triggers_for(sun, ["audio"], all_on)
    check("일요일 오디오 전체 트리거", [t["at"].strftime("%m-%d %H:%M") for t in trig_sun], ["01-09 13:00", "01-09 20:00", "01-10 10:00", "01-10 11:00", "01-10 12:00"])
    check("일요일 12:00 합침", [t["types"] for t in trig_sun][-1], ["hours1"])

    # 4) 메시지 문구
    m1 = build_message(thu, ["audio"], ["hours3"], "이학남", trig[1]["at"])
    check("3시간 전 제목", m1["title"], "[임명] 오늘 오후 7:30 집회 · 오디오")
    check("3시간 전 본문", m1["body"], "이학남 — 오늘 집회 오디오 담당입니다.")
    m2 = build_message(thu, ["audio"], ["dayBeforeEvening"], "이학남", trig[0]["at"])
    check("하루 전 저녁 제목", m2["title"], "[임명] 내일 오후 7:30 집회 · 오디오")
    m3 = build_message(thu, ["mic2"], ["hours1"], "한대교", thu and dt.datetime(2027, 1, 7, 18, 30, tzinfo=KST))
    check("이동 마이크 본문", m3["body"], "한대교 — 오늘 이동 마이크 2 담당입니다.")
    m4 = build_message(sun, ["video"], ["dayBeforeSame"], "강현석", trig_sun[0]["at"])
    check("24시간 전 제목(토요일→일요일)", m4["title"], "[임명] 내일 오후 1:00 집회 · 비디오")
    check("24시간 전 본문", m4["body"], "강현석 — 내일 집회 비디오 담당입니다.")
    m5 = build_message(thu, ["audio", "mic1"], ["hours3"], "이학남", trig[1]["at"])
    check("두 임명 합친 본문", m5["body"], "이학남 — 오늘 집회 오디오 담당입니다. 이동 마이크 1 담당입니다.")

    # 5) 중복 방지 키
    check("키 형식(하루 전 저녁)", trigger_key(thu, "이학남", trig[0]["at"]), "2027-01-07__이학남__0106-2000")
    check("키 형식(당일 16:30)", trigger_key(thu, "이학남", trig[1]["at"]), "2027-01-07__이학남__0107-1630")

    # 6) 발송 창(window) 경계: 예정 시각 ~ +허용 지연(분) 안에서만
    users = {
        "이학남": {"name": "이학남", "status": "approved", "notify": {**DEFAULT_NOTIFY, "hours1": True}, "fcmTokens": []},
        "강현석": {"name": "강현석", "status": "approved", "notify": {**DEFAULT_NOTIFY, "hours1": True}, "fcmTokens": []},
        "대기자": {"name": "대기자", "status": "pending", "notify": {**DEFAULT_NOTIFY, "hours1": True}, "fcmTokens": []},
    }
    assignments = [thu, {**sun, "mic1": "대기자"}]
    t_3h = dt.datetime(2027, 1, 7, 16, 30, tzinfo=KST)
    # 1/7 16:30(3시간 전)에는 이학남(오디오) · 강현석(비디오) 두 사람이 대상
    check("정확히 예정 시각 → 발송(2명)", sorted(d["name"] for d in collect_due(assignments, users, t_3h, 60)), ["강현석", "이학남"])
    check("예정 9분 뒤 → 발송(2명)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=9), 60)), 2)
    check("예정 60분 정각 → 발송(2명)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=60), 60)), 2)
    check("예정 60분 1초 → 지남(건너뜀)", len(collect_due(assignments, users, t_3h + dt.timedelta(minutes=60, seconds=1), 60)), 0)
    check("예정 1초 전 → 아직 아님", len(collect_due(assignments, users, t_3h - dt.timedelta(seconds=1), 60)), 0)

    # 18:30(1시간 전) 에는 승인된 대상이 이학남(오디오) · 강현석(비디오) 두 명
    t_1830 = dt.datetime(2027, 1, 7, 18, 30, tzinfo=KST)
    due_1830 = collect_due(assignments, users, t_1830, 60)
    check("18:30 대상", sorted(d["name"] for d in due_1830), ["강현석", "이학남"])
    by_name_1830 = {d["name"]: d for d in due_1830}
    check("18:30 이학남 = 1시간 전 알림", by_name_1830["이학남"]["types"], ["hours1"])
    check("18:30 이학남 제목", by_name_1830["이학남"]["message"]["title"], "[임명] 오늘 오후 7:30 집회 · 오디오")
    check("18:30 강현석 = 비디오만", by_name_1830["강현석"]["duties"], ["video"])

    # 같은 집회에서 두 임명을 받은 사람(1/10 강현석: 이동 마이크 1 + 비디오)은 알림 하나로 합칩니다.
    t_12 = dt.datetime(2027, 1, 10, 12, 0, tzinfo=KST)  # 13:00 집회 → 1시간 전
    due_12 = collect_due([thu, sun], users, t_12, 60)
    by_name_12 = {d["name"]: d for d in due_12}
    check("12:00 대상", sorted(by_name_12.keys()), ["강현석", "이학남"])
    check("두 임명 합친 알림", by_name_12["강현석"]["duties"], ["mic1", "video"])
    check("두 임명 합친 제목", by_name_12["강현석"]["message"]["title"], "[임명] 오늘 오후 1:00 집회 · 이동 마이크 1·비디오")
    check("두 임명 합친 본문", by_name_12["강현석"]["message"]["body"], "강현석 — 오늘 집회 비디오 담당입니다. 이동 마이크 1 담당입니다.")
    check("12:00 이학남 종류", by_name_12["이학남"]["types"], ["hours1"])

    # 7) 승인 안 된 사람은 대상에서 빠짐 (일요일 3시간 전 = 10:00, 강현석 비디오 + 이학남 오디오)
    t_10 = dt.datetime(2027, 1, 10, 10, 0, tzinfo=KST)
    due = collect_due(assignments, users, t_10, 60)
    check("승인 사용자만 대상", sorted(d["name"] for d in due), ["강현석", "이학남"])
    check("승인 대기자 제외", [d["name"] for d in due if d["name"] == "대기자"], [])

    # 8) 설정 꺼진 항목은 발송 안 함
    off = {k: False for k in NOTIFY_ORDER}
    check("모든 설정 꺼짐 → 트리거 없음", triggers_for(thu, ["audio"], off), [])

    # ------------------------------------------------------------------
    # 9) 승인 대기(pending) → 관리자 알림
    # ------------------------------------------------------------------
    admin_with_token = {"name": "박지민", "role": "admin", "status": "approved", "fcmTokens": [{"token": "admin-token-1"}]}
    admin_no_token = {"name": "김관리", "role": "admin", "status": "approved", "fcmTokens": []}
    admin_pending = {"name": "신임관리", "role": "admin", "status": "pending", "fcmTokens": [{"token": "admin-token-2"}]}
    member_user = {"name": "이학남", "role": "member", "status": "approved", "fcmTokens": [{"token": "member-token-1"}]}
    pending_member = {"name": "홍길동", "role": "member", "status": "pending", "createdAt": 1767261600000, "fcmTokens": []}
    all_users = {"박지민": admin_with_token, "김관리": admin_no_token, "신임관리": admin_pending, "이학남": member_user, "홍길동": pending_member}
    order_users = list(all_users.values())

    # 9-1) 대기자가 없으면 알림 0건
    check("승인 대기 없음 → 알림 0건", collect_pending_notifications([], {}), [])

    # 9-2) 관리자 대상: role=admin · status=approved · fcmTokens 보유만 (일반 회원·토큰 없는 관리자·미승인 관리자 제외)
    check("관리자 알림 대상", [a["name"] for a in select_admin_recipients(order_users)], ["박지민"])
    admin_devices = admin_device_list(select_admin_recipients(order_users))
    check("관리자 기기 토큰만", [t for t, _ in admin_devices], ["admin-token-1"])
    check("일반 회원 기기 제외", any(t == "member-token-1" for t, _ in admin_devices), False)
    check("토큰 없는 관리자·미승인 관리자 제외", [a["name"] for a in select_admin_recipients([admin_no_token, admin_pending])], [])
    check("관리자 기기 0개 → 기기 목록 비어 있음", admin_device_list(select_admin_recipients([admin_no_token])), [])
    multi_admins = select_admin_recipients([
        admin_with_token,
        {"name": "부관리", "role": "admin", "status": "approved", "fcmTokens": ["admin-token-3", "admin-token-1"]},
    ])
    check("관리자 2명 → 기기 토큰 합침(중복 제거)", [t for t, _ in admin_device_list(multi_admins)], ["admin-token-1", "admin-token-3"])

    # 9-3) 1명 pending → 알림 1건, 문구·타입·클릭 링크
    items1 = collect_pending_notifications([pending_member], {})
    check("대기자 1명 → 알림 1건", len(items1), 1)
    check("승인 대기 중복 방지 키", items1[0]["key"], "pending__홍길동__1767261600000")
    check("승인 대기 알림 제목", items1[0]["message"]["title"], "새 등록 승인 요청")
    check("승인 대기 알림 본문", items1[0]["message"]["body"], "홍길동님이 등록 승인을 요청했습니다. 관리자 탭에서 확인해 주세요.")
    check("승인 대기 data.type", build_data_payload(items1[0]).get("type"), "pending_user")
    check("승인 대기 클릭 링크", absolute_link("https://cda.web.app/", items1[0]["message"]["url"]), "https://cda.web.app/?tab=admin")
    check("기존 임명 알림 data 에 type 없음", "type" in build_data_payload({"key": "k", "message": m1}), False)
    check("기존 임명 알림 data url 그대로", build_data_payload({"key": "k", "message": m1})["url"], "./?tab=my&date=2027-01-07")

    # 9-4) 중복 방지 키 — createdAt 없으면 0, 다시 요청하면 새 키
    check("createdAt 없음 → 키 끝 __0", pending_user_key({"name": "홍길동"}), "pending__홍길동__0")
    check("다시 요청(새 createdAt) → 다른 키", pending_user_key({"name": "홍길동", "createdAt": 1767269999000}) != items1[0]["key"], True)
    logs_sent = {items1[0]["key"]: {"ok": True, "attempts": 1, "status": "sent"}}
    check("이미 알림 보낸 대기자 → 다시 안 보냄", collect_pending_notifications([pending_member], logs_sent), [])
    check("실패 1회 → 다음 실행에 재시도", len(collect_pending_notifications([pending_member], {items1[0]["key"]: {"ok": False, "attempts": 1}})), 1)
    check("실패 한도(3회) → 제외", collect_pending_notifications([pending_member], {items1[0]["key"]: {"ok": False, "attempts": MAX_ATTEMPTS}}), [])
    check("건너뜀(skipped) 기록 → 제외", collect_pending_notifications([pending_member], {items1[0]["key"]: {"ok": False, "attempts": MAX_ATTEMPTS, "status": "skipped"}}), [])
    again = {"name": "홍길동", "role": "member", "status": "pending", "createdAt": 1767269999000}
    check("거절 후 다시 요청 → 새 키로 1건", [i["key"] for i in collect_pending_notifications([again], logs_sent)], ["pending__홍길동__1767269999000"])
    other = {"name": "김신규", "role": "member", "status": "pending", "createdAt": 1767261600000}
    check("대기자 2명 → 각각 1건(키 다름)", sorted(i["key"] for i in collect_pending_notifications([other, pending_member], {})), ["pending__김신규__1767261600000", "pending__홍길동__1767261600000"])
    check("대기자 2명 중 이미 알린 사람만 제외", [i["key"] for i in collect_pending_notifications([other, pending_member], logs_sent)], ["pending__김신규__1767261600000"])

    # 9-5) process_pending — 실제 발송 대상·sentLogs 기록·dry-run·관리자 기기 0개 (가짜 Firebase로 검사)
    import contextlib
    import io

    class _FakeSnap:
        def __init__(self, data):
            self._data = data
            self.exists = data is not None

        def to_dict(self):
            return dict(self._data) if self._data is not None else None

    class _FakeDoc:
        def __init__(self, store, key):
            self._store, self._key = store, key

        def get(self):
            return _FakeSnap(self._store.get(self._key))

        def set(self, data):
            self._store[self._key] = dict(data)

    class _FakeLogs:
        def __init__(self, store):
            self._store = store

        def document(self, key):
            return _FakeDoc(self._store, key)

    class _FakeDB:
        def __init__(self):
            self.logs = {}

        def collection(self, name):
            if name != "sentLogs":
                raise AssertionError("예상치 못한 컬렉션: %s" % name)
            return _FakeLogs(self.logs)

    class _FakeMessaging:
        class WebpushNotification:
            def __init__(self, **kw):
                self.kw = kw

        class WebpushFCMOptions:
            def __init__(self, **kw):
                self.kw = kw

        class WebpushConfig:
            def __init__(self, **kw):
                self.kw = kw

        class Notification:
            def __init__(self, **kw):
                self.kw = kw

        class UnregisteredError(Exception):
            pass

        class SenderIdMismatchError(Exception):
            pass

        class InvalidArgumentError(Exception):
            pass

        class Message:
            def __init__(self, **kw):
                self.kw = kw

        def __init__(self):
            self.sent = []

        def send(self, message):
            self.sent.append(message)
            return "fake-message-%d" % len(self.sent)

    now_t = dt.datetime(2027, 1, 1, 20, 40, tzinfo=KST)

    # pending 없음 → 발송 0건
    empty_db, empty_msg = _FakeDB(), _FakeMessaging()
    with contextlib.redirect_stdout(io.StringIO()):
        c0 = process_pending(empty_db, empty_msg, [], all_users, "https://cda.web.app/", now_t)
    check("pending 없음 → process_pending 발송 0건", (c0["sent"], len(empty_msg.sent), empty_db.logs), (0, 0, {}))

    # 1명 pending → 관리자 1명 기기에만 발송, 일반 회원 기기 제외
    fake_db, fake_msg = _FakeDB(), _FakeMessaging()
    with contextlib.redirect_stdout(io.StringIO()):
        c1 = process_pending(fake_db, fake_msg, [pending_member], all_users, "https://cda.web.app/", now_t)
    check("1명 pending → 관리자 기기 1대에만 1건 발송", len(fake_msg.sent), 1)
    check("발송 토큰은 관리자 기기", fake_msg.sent[0].kw.get("token"), "admin-token-1")
    check("일반 회원 토큰으로는 발송 안 함", [m.kw.get("token") for m in fake_msg.sent if m.kw.get("token") == "member-token-1"], [])
    check("발송 data.type = pending_user", (fake_msg.sent[0].kw.get("data") or {}).get("type"), "pending_user")
    check("발송 제목", fake_msg.sent[0].kw["notification"].kw["title"], "새 등록 승인 요청")
    check("클릭 링크", fake_msg.sent[0].kw["webpush"].kw["fcm_options"].kw["link"], "https://cda.web.app/?tab=admin")
    sent_log = fake_db.logs.get("pending__홍길동__1767261600000", {})
    check("sentLogs 에 중복 방지 키로 기록(ok)", (sent_log.get("ok"), sent_log.get("kind")), (True, "pending"))
    check("process_pending 반환값", (c1["sent"], c1["skipped"], c1["duplicate"], c1["failed"]), (1, 0, 0, 0))
    with contextlib.redirect_stdout(io.StringIO()):
        c2 = process_pending(fake_db, fake_msg, [pending_member], all_users, "https://cda.web.app/", now_t)
    check("같은 pending 재실행 → 추가 발송 없음", len(fake_msg.sent), 1)
    check("재실행 → 중복 1건으로 셈", (c2["sent"], c2["duplicate"]), (0, 1))

    # dry-run → FCM 전송·sentLogs 쓰기 없음
    dry_db, dry_msg = _FakeDB(), _FakeMessaging()
    dry_out = io.StringIO()
    with contextlib.redirect_stdout(dry_out):
        c3 = process_pending(dry_db, dry_msg, [pending_member], all_users, "https://cda.web.app/", now_t, dry_run=True)
    check("dry-run → FCM 발송 0건", len(dry_msg.sent), 0)
    check("dry-run → sentLogs 쓰기 없음", dry_db.logs, {})
    check("dry-run → 로그에 [dry-run] 출력", "[dry-run]" in dry_out.getvalue(), True)
    check("dry-run → 보낼 건수는 셈", c3["sent"], 1)

    # 관리자 기기(fcmTokens) 0개 → skipped 로그만 남기고 반복 시도 안 함
    no_token_users = {"박지민": admin_no_token}
    skip_db, skip_msg = _FakeDB(), _FakeMessaging()
    skip_out = io.StringIO()
    with contextlib.redirect_stdout(skip_out):
        c4 = process_pending(skip_db, skip_msg, [pending_member], no_token_users, "https://cda.web.app/", now_t)
    check("관리자 기기 0개 → 발송 0 · 건너뜀 1", (len(skip_msg.sent), c4["skipped"]), (0, 1))
    skip_log = skip_db.logs.get("pending__홍길동__1767261600000", {})
    check("관리자 기기 0개 → skipped 기록(시도 한도 채움)", (skip_log.get("status"), skip_log.get("attempts")), ("skipped", MAX_ATTEMPTS))
    check("관리자 기기 0개 → 로그에 건너뜀 출력", "건너뜀" in skip_out.getvalue(), True)
    with contextlib.redirect_stdout(io.StringIO()):
        c5 = process_pending(skip_db, skip_msg, [pending_member], no_token_users, "https://cda.web.app/", now_t)
    check("관리자 기기 0개 재실행 → 반복 시도 없음(중복 1)", (c5["skipped"], c5["duplicate"], len(skip_msg.sent)), (0, 1, 0))

    # ------------------------------------------------------------------
    # 10) v2.0.0: Help 요청 알림
    # ------------------------------------------------------------------
    check("평일 사유 8개", help_reasons_for("2027-01-07", "thursday"),
          ["사회", "기도", "10분 연설", "영보찾", "성경 낭독", "실연", "프로", "회중성서연구"])
    check("주말(일) 사유 4개", help_reasons_for("2027-01-10", "sunday"), ["공강", "파사", "낭독", "기도"])
    check("주말(토) 사유 4개", help_reasons_for("2027-01-09", "saturday"), ["공강", "파사", "낭독", "기도"])
    check("dayType 'sat' → 주말", help_is_weekend("2027-01-09", "sat"), True)
    check("dayType 'sun' → 주말", help_is_weekend("2027-01-10", "sun"), True)
    check("dayType 이 없어도 토요일 → 주말", help_is_weekend("2027-01-09", ""), True)
    check("dayType 이 없어도 일요일 → 주말", help_is_weekend("2027-01-10", ""), True)
    check("목요일(dayType 없음) → 평일 사유", help_reasons_for("2027-01-07", ""), list(HELP_WEEKDAY_REASONS))
    check("Help 설정 없음 → 켜짐", help_notifications_enabled({}), True)
    check("Help 설정 true → 켜짐", help_notifications_enabled({"helpRequestEnabled": True}), True)
    check("Help 설정 false → 꺼짐", help_notifications_enabled({"helpRequestEnabled": False}), False)

    help_users = {
        "이학남": {"name": "이학남", "status": "approved", "fcmTokens": [{"token": "t-ih"}]},
        "강현석": {"name": "강현석", "status": "approved", "fcmTokens": [{"token": "t-gh"}]},
        "이의준": {"name": "이의준", "status": "approved", "fcmTokens": [{"token": "t-ij"}]},
        "한대교": {"name": "한대교", "status": "approved", "fcmTokens": [{"token": "t-hd"}]},
        "김효선": {"name": "김효선", "status": "approved", "fcmTokens": [{"token": "t-kh"}]},
        "최순규": {"name": "최순규", "status": "approved", "fcmTokens": []},
        "홍석현": {"name": "홍석현", "status": "approved", "fcmTokens": [{"token": "t-hs"}]},
        "유현근": {"name": "유현근", "status": "pending", "fcmTokens": [{"token": "t-yh"}]},
        "박지민": {"name": "박지민", "status": "approved", "fcmTokens": [{"token": "t-pj"}]},
    }
    help_req = {
        "id": "req1", "date": "2027-01-07", "assignmentId": "2027-01-07",
        "dutyKey": "audio", "dutyLabel": "오디오", "requesterName": "박지민",
        "source": "hero", "reason": "사회", "customReason": "", "status": "open",
        "createdAt": 1767261600000, "notifiedAt": None,
    }

    hs = select_help_recipients(help_req, [thu], help_users)
    check("Help 대상: 당일 임명자·요청자·미승인 제외", [u["name"] for u in hs], ["김효선", "최순규", "홍석현"])
    check("Help 기기 목록: 토큰 있는 대상만", [t for t, _ in admin_device_list(hs)], ["t-kh", "t-hs"])
    check("Help 당일 임명자 4명 모두 제외", [u["name"] for u in hs if u["name"] in ("이학남", "강현석", "이의준", "한대교")], [])
    check("Help 요청자 본인 제외", [u["name"] for u in hs if u["name"] == "박지민"], [])
    only_busy_users = {k: help_users[k] for k in ("이학남", "강현석", "이의준", "한대교")}
    check("Help 모두 당일 임명 있으면 대상 없음", select_help_recipients(help_req, [thu], only_busy_users), [])
    check("Help 다른 날짜 임명자는 제외하지 않음",
          [u["name"] for u in select_help_recipients({**help_req, "date": "2027-01-10"}, [thu], help_users)],
          ["강현석", "김효선", "이의준", "이학남", "최순규", "한대교", "홍석현"])

    hm = build_help_message(help_req)
    check("Help 제목", hm["title"], "[Help] 1/7 (목) 오디오")
    check("Help 본문", hm["body"], "박지민 · 사회할 동안 대신해줄 형제가 필요합니다.")
    check("Help data.type", build_data_payload({"key": "help__req1", "message": hm}).get("type"), "help_request")
    check("Help 클릭 링크", absolute_link("https://cda.web.app/", hm["url"]), "https://cda.web.app/?tab=my&helpId=req1")
    hm_no_id = build_help_message({k: v for k, v in help_req.items() if k != "id"})
    check("Help 클릭 링크 (문서 ID 없음)", absolute_link("https://cda.web.app/", hm_no_id["url"]), "https://cda.web.app/?tab=my")
    hm_special_id = build_help_message({**help_req, "id": "req 1/x"})
    check("Help 클릭 링크 (ID 인코딩)", hm_special_id["url"], "./?tab=my&helpId=req%201%2Fx")
    check("Help 기타 직접입력 본문", build_help_message({**help_req, "reason": "기타", "customReason": "시험"})["body"], "박지민 · 기타 (시험) / 당일 교대가 필요합니다.")
    check("Help 기타 빈 입력 본문", build_help_message({**help_req, "reason": "기타", "customReason": "  "})["body"], "박지민 · 기타 / 당일 교대가 필요합니다.")
    hm_weekend = build_help_message({**help_req, "id": "req2", "date": "2027-01-10", "dutyKey": "mic1", "dutyLabel": "이동 마이크 1", "reason": "공강"})
    check("Help 주말 제목(일요일)", hm_weekend["title"], "[Help] 1/10 (일) 이동 마이크 1")
    check("Help 주말 본문", hm_weekend["body"], "박지민 · 공강할 동안 대신해줄 형제가 필요합니다.")
    check("Help 중복 방지 키", help_log_key("req1"), "help__req1")

    h_items = collect_help_notifications([help_req], [thu], help_users, {})
    check("Help 알림 항목 1건", len(h_items), 1)
    check("Help 항목 키", h_items[0]["key"], "help__req1")
    check("Help 이미 보낸 요청은 제외", collect_help_notifications([help_req], [thu], help_users, {"help__req1": {"ok": True, "attempts": 1}}), [])
    check("Help 실패 1회는 다음 실행에 재시도", len(collect_help_notifications([help_req], [thu], help_users, {"help__req1": {"ok": False, "attempts": 1}})), 1)
    check("Help 실패 한도(3회) → 제외", collect_help_notifications([help_req], [thu], help_users, {"help__req1": {"ok": False, "attempts": MAX_ATTEMPTS}}), [])
    check("Help status 가 open 아니면 제외", collect_help_notifications([{**help_req, "status": "done"}], [thu], help_users, {}), [])

    class _HelpFakeDoc:
        def __init__(self, store, key):
            self._store, self._key = store, key

        def get(self):
            data = self._store.get(self._key)
            snap = _FakeSnap(data)
            return snap

        def set(self, data):
            self._store[self._key] = dict(data)

        def update(self, patch):
            if self._key not in self._store:
                raise KeyError(self._key)
            self._store[self._key].update(dict(patch))

    class _HelpFakeColl:
        def __init__(self, store):
            self._store = store

        def document(self, key):
            return _HelpFakeDoc(self._store, key)

    class _HelpFakeDB:
        def __init__(self, help_requests=None):
            self.collections = {"sentLogs": {}, "helpRequests": dict(help_requests or {})}

        def collection(self, name):
            if name not in self.collections:
                raise AssertionError("예상치 못한 컬렉션: %s" % name)
            return _HelpFakeColl(self.collections[name])

    now_h = dt.datetime(2027, 1, 2, 12, 0, tzinfo=KST)
    hdb, hmsg = _HelpFakeDB({"req1": dict(help_req)}), _FakeMessaging()
    with contextlib.redirect_stdout(io.StringIO()):
        hc1 = process_help_request_notifications(hdb, hmsg, [help_req], [thu], help_users, "https://cda.web.app/", now_h)
    check("Help 발송: 토큰 있는 대상 2대에만", sorted(m.kw.get("token") for m in hmsg.sent), ["t-hs", "t-kh"])
    check("Help 당일 임명자·요청자·미승인 기기로는 발송 안 함",
          [m.kw.get("token") for m in hmsg.sent if m.kw.get("token") in ("t-ih", "t-gh", "t-ij", "t-hd", "t-pj", "t-yh")], [])
    check("Help 발송 제목", hmsg.sent[0].kw["notification"].kw["title"], "[Help] 1/7 (목) 오디오")
    check("Help 발송 본문", hmsg.sent[0].kw["notification"].kw["body"], "박지민 · 사회할 동안 대신해줄 형제가 필요합니다.")
    check("Help 발송 data.type", (hmsg.sent[0].kw.get("data") or {}).get("type"), "help_request")
    check("Help 발송 data.url", (hmsg.sent[0].kw.get("data") or {}).get("url"), "./?tab=my&helpId=req1")
    check("Help 발송 클릭 링크", hmsg.sent[0].kw["webpush"].kw["fcm_options"].kw["link"], "https://cda.web.app/?tab=my&helpId=req1")
    hlog = hdb.collections["sentLogs"].get("help__req1", {})
    check("Help sentLogs 기록", (hlog.get("ok"), hlog.get("kind"), hlog.get("requesterName")), (True, "help", "박지민"))
    check("Help 요청 문서 notifiedAt 기록", isinstance(hdb.collections["helpRequests"]["req1"].get("notifiedAt"), int), True)
    check("Help process 반환값", (hc1["sent"], hc1["skipped"], hc1["duplicate"], hc1["failed"]), (1, 0, 0, 0))
    with contextlib.redirect_stdout(io.StringIO()):
        hc2 = process_help_request_notifications(hdb, hmsg, [help_req], [thu], help_users, "https://cda.web.app/", now_h)
    check("Help 재실행 → 추가 발송 없음", len(hmsg.sent), 2)
    check("Help 재실행 → 중복 1건", (hc2["sent"], hc2["duplicate"]), (0, 1))

    ddb, dmsg, dout = _HelpFakeDB({"req1": dict(help_req)}), _FakeMessaging(), io.StringIO()
    with contextlib.redirect_stdout(dout):
        dc = process_help_request_notifications(ddb, dmsg, [help_req], [thu], help_users, "https://cda.web.app/", now_h, dry_run=True)
    check("Help dry-run → FCM 발송 0건", len(dmsg.sent), 0)
    check("Help dry-run → sentLogs 쓰기 없음", ddb.collections["sentLogs"], {})
    check("Help dry-run → [dry-run] 출력", "[dry-run]" in dout.getvalue(), True)
    check("Help dry-run → 보낼 건수는 셈", dc["sent"], 1)

    edb, emsg = _HelpFakeDB({"req1": dict(help_req)}), _FakeMessaging()
    with contextlib.redirect_stdout(io.StringIO()):
        ec = process_help_request_notifications(edb, emsg, [help_req], [thu], help_users, "https://cda.web.app/", now_h, enabled=False)
    check("Help 기능 꺼짐 → 발송 0건·기록 없음", (len(emsg.sent), ec["sent"], edb.collections["sentLogs"]), (0, 0, {}))

    sb, smsg = _HelpFakeDB({"req1": dict(help_req)}), _FakeMessaging()
    with contextlib.redirect_stdout(io.StringIO()):
        sc = process_help_request_notifications(sb, smsg, [help_req], [thu], only_busy_users, "https://cda.web.app/", now_h)
    slog = sb.collections["sentLogs"].get("help__req1", {})
    check("Help 대상 없음 → 건너뜀 기록", (len(smsg.sent), sc["skipped"], slog.get("status"), slog.get("attempts")), (0, 1, "skipped", MAX_ATTEMPTS))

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
