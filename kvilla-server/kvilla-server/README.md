# K-VILLA — 앱 + 서버 (주문이 실시간으로 매장에 도착)

고객 앱과 "Modo tienda"(매장 모드)가 **하나의 앱**이고, 이 서버가 주문을 받아 매장 화면에 즉시 보내 줍니다.
(이전의 "브라우저 안에만 저장" 방식이 주문이 안 보이던 원인이었습니다.)

## 구성
- `server.js` — 주문 접수, 실시간 전송(SSE), 매장 로그인, 푸시 알림
- `public/index.html` — 고객 앱 + 매장 모드 (메뉴, 사진, Menu PDF, WhatsApp 버튼 포함)
- `public/sw.js` — 앱이 닫혀 있어도 알림을 받기 위한 서비스 워커

## 인터넷에 올리기 (Render 예시)
1. 이 폴더를 GitHub 저장소에 올립니다.
2. render.com → New → **Web Service** → 저장소 선택
   - Build Command: `npm install`
   - Start Command: `npm start`
3. Environment 변수:
   - `STORE_PASSWORD` = 매장 비밀번호 (**필수**, 6자 이상)
   - `DATA_DIR` = `/data` (아래 "중요" 참고)
4. 발급된 `https://...onrender.com` 주소를 고객에게 공유합니다.

### 중요: 데이터 보존
서버는 주문과 푸시 구독을 `DATA_DIR` 폴더의 파일에 저장합니다.
Render **무료 플랜은 디스크가 재시작 때마다 지워지고** 15분 동안 접속이 없으면 잠듭니다.
주문 기록을 유지하려면 Render의 유료 플랜 + **Disk**(마운트 경로 `/data`) 또는 디스크를 지원하는 호스팅(Railway 볼륨, Fly.io 볼륨, VPS)을 쓰세요.

## 사용법
- **고객**: 주소 접속 → 주문. 주문 상태(조리 중/배달 중/도착)가 실시간으로 보입니다.
- **매장**: 같은 주소 → 🔒 Modo tienda → 비밀번호 → 주문이 1초 안에 화면에 뜨고 소리가 납니다.
  - 🔔 알림(소리) 켜기, 📲 푸시 알림 켜기를 한 번씩 누르세요.
  - 푸시는 앱 창이 닫혀 있어도 도착합니다. **iPhone**은 Safari에서 "홈 화면에 추가" 후 앱으로 열어야 하고 iOS 16.4 이상이 필요합니다.
- 서버에 연결되지 않으면 고객 앱이 자동으로 WhatsApp 주문 메시지를 열어 줍니다(백업).

## 로컬 테스트
```
npm install
STORE_PASSWORD=mi-clave-123 npm start     # http://localhost:3000
```
