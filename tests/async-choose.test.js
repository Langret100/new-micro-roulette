// The wheel keeps spinning while the shared server decides, then lands exactly on its answer.
const assert=require('node:assert/strict');
const {WheelGame,winningIndex,PENDING}=require('../public/roulette-core.js');

// BLE path: the shake ends, the server answer arrives 250 ms later.
for(const answer of [0,1,2,3,4]){
  const g=new WheelGame(5);g.sample(0,0,1,0);g.state='spinning';g.startedAt=100;
  g.lastPacketAt=5100;g.lastMotion=5100;g.velocity=20;g.angle=1;g.peakPower=70;
  let asked=null;g.onChoose=peak=>{asked=peak;return PENDING;};
  assert.equal(g.tick(.02,5100),'choosing');
  assert.equal(asked,70,'server receives the peak power');
  assert.equal(g.state,'choosing');
  const before=g.angle;
  for(let t=5120;t<=5350;t+=20)assert.equal(g.tick(.02,t),'choosing');
  assert.notEqual(g.angle,before,'wheel keeps turning while waiting');
  assert.ok(g.velocity>=8,'never stalls while waiting');
  assert.equal(g.sample(1,1,1,5360),null,'shakes are ignored while waiting');
  assert.equal(g.resolveChoice(answer,5360),true);
  assert.equal(g.state,'decelerating');
  let done=false;for(let t=5380;t<=5700;t+=20)if(g.tick(.02,t)===true)done=true;
  assert.ok(done);assert.equal(g.state,'result');
  assert.equal(g.resultIndex,answer);assert.equal(winningIndex(g.angle,5),answer);
}
// Manual drag path: release, wait, then the usual 2 s coast onto the server's answer.
{
  const g=new WheelGame(4);g.onChoose=()=>PENDING;
  g.beginManual(0,0);for(let i=1;i<12;i++)g.moveManual(i*.05,i*24);
  assert.equal(g.endManual(300),'choosing');
  for(let t=320;t<900;t+=20)g.tick(.02,t);
  assert.equal(g.resolveChoice(2,900),true);
  assert.equal(g.decelMs,2000);
  for(let t=920;t<=3000;t+=20)g.tick(.02,t);
  assert.equal(g.state,'result');assert.equal(g.resultIndex,2);assert.equal(winningIndex(g.angle,4),2);
}
// No answer: the round is voided, never awarded.
{
  const g=new WheelGame(4);g.onChoose=()=>PENDING;g.beginManual(0,0);g.moveManual(.3,30);g.endManual(60);
  assert.equal(g.cancelChoice(),true);assert.equal(g.state,'invalid');
  assert.equal(g.resolveChoice(1,100),false,'a late answer after cancelling is ignored');
}
// Practice rounds still answer synchronously.
{
  const g=new WheelGame(4);g.onChoose=()=>3;g.beginManual(0,0);g.moveManual(2,20);
  assert.equal(g.endManual(40),true);assert.equal(g.state,'decelerating');
}
console.log('PASS: async server choice keeps spinning, lands on the answer, cancels cleanly; practice stays sync');
