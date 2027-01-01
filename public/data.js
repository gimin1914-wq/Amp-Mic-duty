/*
 * 앰프/마이크 임명 — 초기 임명표 시드 데이터 (2027년 1~2월)
 * ------------------------------------------------------------------
 * · 이 파일은 앱이 처음 실행될 때(로컬 테스트 모드 / Firebase 첫 시드) 사용하는 기본값입니다.
 * · 관리자 화면에서 임명표를 수정하면 localStorage(로컬 모드) 또는 Firestore(배포 모드)에 저장되며
 *   이 파일은 "초기 시드"로만 쓰입니다.
 * · 날짜는 모두 2027년, 시각은 한국 시간(KST) 기준입니다.
 *   목요일 집회 19:30 시작 → 오디오/비디오 19:00 도착
 *   일요일 집회 13:00 시작 → 오디오/비디오 12:30 도착
 *   2027-02-13(토)은 '토요일 변경' 특별일 (13:00 시작 / 12:30 도착)
 */
window.DUTY_DATA = {
  "meta": {
    "appName": "앰프/마이크 임명",
    "congregation": "앰프/마이크 임명",
    "year": 2027,
    "version": 1,
    "timezone": "Asia/Seoul",
    "timezoneOffsetMinutes": 540
  },
  "slots": {
    "thursday": {
      "label": "목요일",
      "shortLabel": "목",
      "startTime": "19:30",
      "arrivalTime": "19:00"
    },
    "sunday": {
      "label": "일요일",
      "shortLabel": "일",
      "startTime": "13:00",
      "arrivalTime": "12:30"
    },
    "saturday": {
      "label": "토요일",
      "shortLabel": "토",
      "startTime": "13:00",
      "arrivalTime": "12:30"
    }
  },
  "duties": {
    "mic1": {
      "key": "mic1",
      "group": "mic",
      "label": "이동 마이크 1",
      "shortLabel": "MIC1",
      "fullLabel": "이동 마이크 1 (MIC1)",
      "needsArrival": false
    },
    "mic2": {
      "key": "mic2",
      "group": "mic",
      "label": "이동 마이크 2",
      "shortLabel": "MIC2",
      "fullLabel": "이동 마이크 2 (MIC2)",
      "needsArrival": false
    },
    "audio": {
      "key": "audio",
      "group": "av",
      "label": "오디오",
      "shortLabel": "오디오",
      "fullLabel": "회중 앰프 · 오디오",
      "needsArrival": true
    },
    "video": {
      "key": "video",
      "group": "av",
      "label": "비디오",
      "shortLabel": "비디오",
      "fullLabel": "회중 앰프 · 비디오",
      "needsArrival": true
    }
  },
  "members": [
    "강현석",
    "김일호",
    "김효선",
    "박지민",
    "유현근",
    "이의준",
    "이학남",
    "임희재",
    "진현준",
    "최순규",
    "최현우",
    "한대교",
    "홍석현"
  ],
  "admin": {
    "name": "박지민",
    "defaultPassword": "1914",
    "salt": "cda-admin-parkjimin-2027",
    "passwordHash": "994d0d3afbcde955a0cfd6e142f9392567b3091bfb57f722f310b04462fcde56"
  },
  "defaultNotifySettings": {
    "dayBeforeEvening": true,
    "dayBeforeSame": false,
    "hours3": true,
    "hours2": false,
    "hours1": true,
    "arrival30": true
  },
  "assignments": [
    {
      "id": "2027-01-03",
      "date": "2027-01-03",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "강현석",
      "mic2": "유현근",
      "audio": "이학남",
      "video": "박지민",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-07",
      "date": "2027-01-07",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "이의준",
      "mic2": "한대교",
      "audio": "이학남",
      "video": "강현석",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-10",
      "date": "2027-01-10",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "강현석",
      "mic2": "한대교",
      "audio": "이학남",
      "video": "강현석",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-14",
      "date": "2027-01-14",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "이의준",
      "mic2": "홍석현",
      "audio": "최현우",
      "video": "강현석",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-17",
      "date": "2027-01-17",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "강현석",
      "mic2": "홍석현",
      "audio": "최현우",
      "video": "강현석",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-21",
      "date": "2027-01-21",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "진현준",
      "mic2": "최순규",
      "audio": "임희재",
      "video": "최현우",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-24",
      "date": "2027-01-24",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "진현준",
      "mic2": "최순규",
      "audio": "임희재",
      "video": "박지민",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-28",
      "date": "2027-01-28",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "김일호",
      "mic2": "김효선",
      "audio": "임희재",
      "video": "최현우",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-01-31",
      "date": "2027-01-31",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "김일호",
      "mic2": "김효선",
      "audio": "임희재",
      "video": "박지민",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-04",
      "date": "2027-02-04",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "유현근",
      "mic2": "이의준",
      "audio": "박지민",
      "video": "최현우",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-07",
      "date": "2027-02-07",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "강현석",
      "mic2": "유현근",
      "audio": "박지민",
      "video": "최현우",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-11",
      "date": "2027-02-11",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "김일호",
      "mic2": "진현준",
      "audio": "강현석",
      "video": "최현우",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-13",
      "date": "2027-02-13",
      "dayType": "saturday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "",
      "mic2": "",
      "audio": "강현석",
      "video": "임희재",
      "isSpecialDay": true,
      "note": "토요일 변경"
    },
    {
      "id": "2027-02-14",
      "date": "2027-02-14",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "김일호",
      "mic2": "진현준",
      "audio": "",
      "video": "",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-18",
      "date": "2027-02-18",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "최순규",
      "mic2": "한대교",
      "audio": "임희재",
      "video": "이학남",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-21",
      "date": "2027-02-21",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "최순규",
      "mic2": "한대교",
      "audio": "임희재",
      "video": "이학남",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-25",
      "date": "2027-02-25",
      "dayType": "thursday",
      "startTime": "19:30",
      "arrivalTime": "19:00",
      "mic1": "이의준",
      "mic2": "홍석현",
      "audio": "박지민",
      "video": "이학남",
      "isSpecialDay": false,
      "note": ""
    },
    {
      "id": "2027-02-28",
      "date": "2027-02-28",
      "dayType": "sunday",
      "startTime": "13:00",
      "arrivalTime": "12:30",
      "mic1": "김효선",
      "mic2": "홍석현",
      "audio": "박지민",
      "video": "이학남",
      "isSpecialDay": false,
      "note": ""
    }
  ]
};
