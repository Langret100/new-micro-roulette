// 웹 룰렛용: 가속도 Bluetooth 서비스. 연결되면 체크, 끊기면 다이아몬드 표시.
// 프로젝트 설정: No Pairing Required (roulette-accelerometer.hex 와 같은 내용)
bluetooth.startAccelerometerService()
bluetooth.onBluetoothConnected(function () {
    basic.showIcon(IconNames.Yes)
})
bluetooth.onBluetoothDisconnected(function () {
    basic.showIcon(IconNames.Diamond)
})
basic.showIcon(IconNames.Diamond)
