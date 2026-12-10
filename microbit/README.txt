마이크로비트 V2 · 웹 룰렛 Bluetooth 가속도 서비스

■ 가장 쉬운 방법 (권장)
1) 이 폴더의 roulette-accelerometer.hex 를 받습니다. (룰렛 운영 패널의 "전용 HEX 받기" 버튼과 같은 파일)
2) 마이크로비트를 USB로 연결하고, 나타나는 MICROBIT 드라이브에 HEX 파일을 복사합니다.
3) 웨일북 설정 > 블루투스에 예전 BBC micro:bit 항목이 있으면 삭제합니다.
4) 룰렛 화면의 마이크로비트 연결 버튼에서 기기를 선택합니다.
   마이크로비트 화면: 다이아몬드 = 연결 대기, 체크 = 연결됨
5) 여러 대를 함께 쓸 때: 마이크로비트의 A 버튼을 누르면 자기 이름(예: zevip)이 흐릅니다.
   연결 목록에서 "BBC micro:bit [zevip]" 처럼 같은 이름을 고르세요. 웨일북 1대 = 마이크로비트 1대.

이 HEX는 MakeCode에서 "No Pairing Required(페어링 불필요)"로 빌드했습니다.
MakeCode 기본값(JustWorks 페어링)으로 만든 HEX는 페어링된 기기만 받아 주므로
웨일북(크롬OS 계열)에서 "Unknown error when connecting to the device" 로 연결이 거부됩니다.

■ 직접 만들 때
1) https://makecode.microbit.org/ 에서 새 프로젝트
2) 확장에서 Bluetooth 추가 (radio 확장과 충돌하면 Bluetooth 선택)
3) 톱니바퀴 > 프로젝트 설정에서 반드시 "No Pairing Required" 선택
4) JavaScript 편집기에 main.ts 내용을 붙여넣고 Download

중요: USB 연결만으로 룰렛과 데이터 통신이 되는 것은 아닙니다. 데이터는 Bluetooth로 받습니다.
