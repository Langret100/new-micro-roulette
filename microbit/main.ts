// 웹 룰렛용: 가속도 Bluetooth 서비스. 연결되면 체크, 끊기면 다이아몬드 표시.
// A 버튼: 이 마이크로비트의 이름(연결 목록의 "BBC micro:bit [이름]")을 화면에 표시.
// 프로젝트 설정: No Pairing Required (roulette-accelerometer.hex 와 같은 내용)
let connected = false
bluetooth.startAccelerometerService()
bluetooth.onBluetoothConnected(function () {
    connected = true
    basic.showIcon(IconNames.Yes)
})
bluetooth.onBluetoothDisconnected(function () {
    connected = false
    basic.showIcon(IconNames.Diamond)
})
input.onButtonPressed(Button.A, function () {
    basic.showString(control.deviceName())
    basic.showIcon(connected ? IconNames.Yes : IconNames.Diamond)
})
basic.showIcon(IconNames.Diamond)
