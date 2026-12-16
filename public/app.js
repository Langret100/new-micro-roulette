/* Capsule Shake! (shared-stock server version). BLE provides motion; prizes and stock live on
   one Cloudflare Durable Object per room, so 5–8 roulettes share them and never over-issue. */
(() => {
  'use strict';
  const {TAU,clamp,wrap,winningIndex,WheelGame,PENDING} = window.RouletteCore;
  const secureRandom=()=>{if(crypto?.getRandomValues){const a=new Uint32Array(1);crypto.getRandomValues(a);return a[0]/4294967296;}return Math.random();};
  const Stock = window.CapsuleInventory;
  const SERVICE = 'e95d0753-251d-470a-a062-fa1922dfa9a8';
  const DATA = 'e95dca4b-251d-470a-a062-fa1922dfa9a8';
  const PERIOD = 'e95dfb24-251d-470a-a062-fa1922dfa9a8';
  // Fallback when 보상명단.txt cannot be read. Grade 1 = best, 5 = lowest.
  const DEFAULT_ROWS = [{grade:1,name:'크리스마스 키캡',limit:140,perBlock:20},{grade:2,name:'크리스마스 말랑이',limit:130,perBlock:20},{grade:3,name:'카카오프렌즈 연습장',limit:110},{grade:4,name:'랜덤과자',limit:140},{grade:5,name:'핫팩 2개',limit:190}];
  const GRADE_NAMES=['','1등급','2등급','3등급','4등급','5등급'];
  const GRADE_LABELS=['','1등급 (최상)','2등급','3등급','4등급','5등급 (최하)'];
  const MODE_LABELS={stock:'남은 수량 비례',grade:'등급 확률 고정'};
  const quotaLabel=()=>`${blockSize}번마다 개수`;
  const SOUND_FILES=['start','shake','tick','boost','reveal','win','soldout','brake','countdown','legendary'];
  const COLORS=['#8760EA','#FF82B8','#FFCD60','#45D5CD','#AD78EF','#FF9882','#63C7F9','#B3DE76','#F6B75B','#C38BF7','#5CCCA2','#E994C8','#90A8FE','#EEC267','#6ED8E1','#FB9393'];
  const $=id=>document.getElementById(id);
  let storageError=false;
  function load(key, fallback){try{let v=localStorage.getItem(key);return v===null?fallback:JSON.parse(v);}catch(_){return fallback;}}
  function save(key,data){try{localStorage.setItem(key,JSON.stringify(data));}catch(_){storageError=true;showWarning('⚠ 브라우저 저장이 차단되어 이 기기 설정(방 코드·접속 키 등)이 새로고침 후 사라질 수 있습니다. 브라우저 저장소를 허용해 주세요.');}}
  // Prizes, stock and history come from the shared server (see Shared below).
  let inventory=[],history=[],drawMode='stock',quotaMode=true,quotaInfo=null,blockSize=120,serverVersion=-1,serverScreens=0;
  // What the shared server uses to pick: 'N번마다 개수' when on, otherwise the chosen draw mode.
  const modeLabel=()=>quotaMode?quotaLabel()+(quotaInfo?` (${quotaInfo.no}번째 묶음 · ${quotaInfo.used}/${quotaInfo.size}번)`:''):(MODE_LABELS[drawMode]||drawMode);
  let autoNext=load('capsule-auto',true)!==false;
  const readDuration=v=>Number.isInteger(Number(v))&&Number(v)>=3&&Number(v)<=10?Number(v):4;
  let spinDurationSec=readDuration(load('capsule-spin-duration',4));
  // New display mode defaults to a full-screen wheel. Legacy panel preference is not carried over.
  let presentation=load('capsule-stage-v3',true)!==false;
  let soundOn=load('capsule-sound',true)!==false;
  let volume=clamp(Number(load('capsule-volume',65))||0,0,100);
  let roundSlots=Stock.available(inventory);
  let game=new WheelGame(Math.max(1,roundSlots.length),{maxShakeMs:spinDurationSec*1000});
  let device=null,characteristic=null,isConnecting=false,isTesting=false,demoRound=false,testTimer=null;
  let blePackets=0,bleLastPacketAt=0,bleRateAt=0,bleRateCount=0,bleRate=0,bleWatchdog=null,bleStreamWarned=false;
  let linkGen=0,reconnecting=false,reconnectTimer=null,reconnectAttempt=0,reconnectDeadline=0,userDisconnect=false,deviceHadData=false,wakeLock=null;
  let autoTimer=null,countdownTimer=null,stingerTimer=null,legendTimer=null,lastFrameAt=performance.now(),lastDrawAngle=NaN,lastUiAt=-Infinity;
  let lastPointed=-1,lastTickAt=0,lastPlayedShake=0,lastPowerTier=0,lastPowerMessage=0,revealed=false;
  let pendingReveal=false,bonusQueued=false,bonusRound=false,drawInFlight=null,lastDraw=null;
  let manualPointer=null;
  let rewardSource='서버에서 불러오는 중';
  let bluetoothAvailable=!!(navigator.bluetooth && window.isSecureContext);
  const canvas=$('wheelCanvas'),ctx=canvas.getContext('2d');
  let canvasSize=0,dpr=1;

  class GameAudio {
    constructor(){
      this.ctx=null;this.master=null;this.compressor=null;this.loading=null;
      this.buffers=new Map();this.errors=new Set();this.activeSources=new Set();
      this.playTrace=[];
    }
    async prepare(){
      if(this.ctx)return;
      if(!window.AudioContext&&!window.webkitAudioContext)return;
      this.ctx=new (window.AudioContext||window.webkitAudioContext)();
      this.master=this.ctx.createGain();
      this.master.gain.value=volume/100*.72;
      this.compressor=this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value=-13;
      this.compressor.knee.value=12;
      this.compressor.ratio.value=3;
      this.compressor.attack.value=.004;
      this.compressor.release.value=.18;
      this.master.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
      this.loading=this.loadClips(); // Decode before the first participant interacts.
    }
    async unlock(){
      if(!soundOn)return;
      try{
        await this.prepare();
        if(this.ctx&&this.ctx.state!=='running')await this.ctx.resume();
      }catch(_){showWarning('오디오 시작에 실패했습니다. 화면을 터치한 뒤 소리 점검을 실행해 주세요.');}
    }
    async loadClips(){
      $('soundDiagnostic').textContent=`🔄 효과음 ${SOUND_FILES.length}종 준비 중…`;
      await Promise.all(SOUND_FILES.map(async name=>{
        try{
          const response=await fetch('sounds/'+name+(name==='brake'?'.wav':'.mp3'),{cache:'force-cache'});
          if(!response.ok)throw new Error('missing: '+name);
          const buffer=await this.ctx.decodeAudioData(await response.arrayBuffer());
          if(!Number.isFinite(buffer.duration)||buffer.duration<.04)throw new Error('invalid audio: '+name);
          this.buffers.set(name,buffer);
        }catch(_){this.errors.add(name);}
      }));
      $('soundDiagnostic').textContent=this.errors.size
        ?`⚠ 효과음 ${this.buffers.size}/${SOUND_FILES.length} 준비 · 누락: ${Array.from(this.errors).join(', ')}`
        :`✓ 효과음 ${SOUND_FILES.length}/${SOUND_FILES.length} 파일 정상 · 버튼으로 각각 시연 가능`;
    }
    setVolume(n){if(this.master)this.master.gain.value=n/100*.72;}
    stopAll(){
      for(const source of this.activeSources){try{source.stop();}catch(_){}}
    }
    play(name,loudness=1,rate=1){
      if(!soundOn || !this.ctx || this.ctx.state!=='running')return false;
      const buffer=this.buffers.get(name);
      if(!buffer)return false;
      const source=this.ctx.createBufferSource(),gain=this.ctx.createGain();
      source.buffer=buffer;source.playbackRate.value=clamp(rate,.65,1.35);gain.gain.value=clamp(loudness,0,1);
      source.connect(gain);gain.connect(this.master);
      this.activeSources.add(source);
      source.onended=()=>{this.activeSources.delete(source);source.disconnect();gain.disconnect();};
      source.start();
      this.playTrace.push({name,time:performance.now()});
      if(this.playTrace.length>200)this.playTrace.shift();
      return true;
    }
  }
  const audio=new GameAudio();
  audio.prepare().catch(()=>{});
  const SOUND_LABELS={start:'출발',shake:'흔들기',tick:'룰렛 클릭',boost:'가속',reveal:'두구두구',win:'당첨 팡파르',soldout:'품절',brake:'끼익 브레이크',countdown:'3·2·1 묵직한 퉁',legendary:'전설 전용 시네마틱'};
  let soundTestBusy=false, soundTestToken=0, lastRevealSoundAt=-Infinity, lastCountdownSecond=null;

  $('autoNext').checked=autoNext;
  $('spinDuration').value=String(spinDurationSec);
  function refreshDurationHelp(){
    const lead=spinDurationSec-3;
    $('durationHelp').textContent=`${lead?`처음 ${lead}초는 숫자 없이 가속, 이후`:'시작 즉시'} 3·2·1 카운트다운 · 전체 ${spinDurationSec}초 · 이 기기에 저장`;
  }
  refreshDurationHelp();
  document.body.classList.toggle('presentation-mode',presentation);
  document.body.classList.toggle('drawer-open',!presentation);
  $('operatorBackdrop').hidden=presentation;
  $('presentBtn').textContent=presentation?'⚙ 운영':'✕ 닫기';
  $('presentBtn').setAttribute('aria-expanded',String(!presentation));
  $('soundToggle').checked=soundOn;
  $('volumeSlider').value=String(volume);
  $('volumeValue').textContent=volume+'%';
  function showWarning(message){
    $('warning').textContent=message;$('warning').hidden=!message;
    $('stageToast').textContent=message;$('stageToast').hidden=!message;
  }
  // ===== Shared stock server =====
  // Every roulette just opens the same address; room defaults to 'main' and each device names itself.
  // The operator code unlocks prize/stock changes. It stays in memory only (never saved on the
  // Whalebook) and locks again 10 minutes after its last use, because players use these screens.
  const Shared=(()=>{
    const params=new URLSearchParams(location.search);
    const hash=new URLSearchParams(location.hash.replace(/^#/,''));
    const cleanRoom=v=>String(v||'').trim().toLowerCase().replace(/[^a-z0-9-]/g,'').slice(0,32);
    if(params.get('room'))save('roulette-room',cleanRoom(params.get('room')));
    if(hash.get('room'))save('roulette-room',cleanRoom(hash.get('room')));
    if(params.get('server'))save('roulette-server',params.get('server'));
    if(params.get('device'))save('roulette-device',String(params.get('device')).slice(0,24));
    if(location.hash){try{window.history.replaceState(null,'',location.pathname+location.search);}catch(_){}}
    const cfg={
      room:cleanRoom(load('roulette-room','main'))||'main',
      key:'',
      server:String(load('roulette-server','')||'').trim().replace(/\/+$/,''),
      device:String(load('roulette-device','')||'')
    };
    if(!cfg.device){cfg.device='룰렛-'+Math.random().toString(36).slice(2,6).toUpperCase();save('roulette-device',cfg.device);}
    let ws=null,wsOpen=false,wsTimer=null,pingTimer=null,pollTimer=null,lastMessageAt=0,lastHttpOkAt=0,retry=0,stateLoaded=false;
    let lastError='',seeding=false,generation=0;
    const base=()=>(cfg.server||location.origin)+'/api/rooms/'+encodeURIComponent(cfg.room);
    const ready=()=>stateLoaded&&(wsOpen||performance.now()-lastHttpOkAt<7000);
    function statusText(){
      if(ready())return `서버 연결됨 · 방 ${cfg.room}`+(serverScreens?` · ${serverScreens}대`:'');
      return lastError||'서버 연결 중…';
    }
    function renderStatus(){
      const on=ready();
      $('serverState').classList.toggle('connected',on);
      $('serverState').classList.toggle('offline',!on);
      $('serverState').querySelector('span').textContent=statusText();
      $('serverDiagnostics').textContent=on
        ?`✓ ${statusText()} · 이 기기: ${cfg.device} · 추첨 방식: ${modeLabel()}`
        :`⚠ ${statusText()} · 연결이 돌아올 때까지 실제 추첨은 멈춰요(연습 회차는 가능).`;
      $('undoLast').disabled=!on||!myLastRecord();
      $('clearHistory').disabled=!on;
    }
    async function request(path,{method='GET',body,timeoutMs=3500}={}){
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      try{
        const response=await fetch(base()+'/'+path,{method,signal:controller.signal,cache:'no-store',
          headers:Object.assign({'Content-Type':'application/json'},cfg.key?{'X-Roulette-Key':cfg.key}:{}),body:body===undefined?undefined:JSON.stringify(body)});
        let data=null;try{data=await response.json();}catch(_){}
        if(!response.ok){
          const error=new Error(data?.message||('서버 오류 '+response.status));
          error.status=response.status;error.code=data?.error;error.data=data;throw error;
        }
        lastHttpOkAt=performance.now();
        if(data?.state)applyServerState(data.state);
        return data;
      }catch(error){
        if(error.name==='AbortError'){const e=new Error('서버 응답 시간 초과');e.status=0;throw e;}
        if(error.status===undefined)error.status=0;
        throw error;
      }finally{clearTimeout(timer);}
    }
    function scheduleReconnect(){
      clearTimeout(wsTimer);
      const delay=Math.min(8000,700*Math.pow(1.6,retry++));
      wsTimer=setTimeout(connect,delay);
    }
    function startPolling(){
      if(pollTimer!==null)return;
      pollTimer=setInterval(async()=>{
        if(wsOpen)return;
        try{await request('state');lastError='';flushCancels();}catch(e){if(e.status===0)lastError='서버에 연결할 수 없어요';}
        renderStatus();onConnectionChange();
      },3000);
    }
    function connect(){
      const gen=++generation;
      clearTimeout(wsTimer);clearInterval(pingTimer);
      if(ws){try{ws.onclose=null;ws.close();}catch(_){}ws=null;}
      wsOpen=false;renderStatus();
      startPolling();
      let socket;
      try{socket=new WebSocket(base().replace(/^http/,'ws')+'/ws');}
      catch(_){lastError='서버 주소를 확인해 주세요';renderStatus();scheduleReconnect();return;}
      ws=socket;
      socket.onopen=()=>{if(gen!==generation)return;wsOpen=true;retry=0;lastError='';lastMessageAt=performance.now();
        pingTimer=setInterval(()=>{
          if(performance.now()-lastMessageAt>40000){try{socket.close();}catch(_){}return;}
          try{socket.send('ping');}catch(_){}
        },15000);
        renderStatus();onConnectionChange();flushCancels();};
      socket.onmessage=event=>{
        if(gen!==generation)return;
        lastMessageAt=performance.now();
        if(event.data==='pong')return;
        try{const msg=JSON.parse(event.data);if(msg.type==='state')applyServerState(msg.state);}catch(_){}
      };
      socket.onclose=()=>{
        if(gen!==generation)return;
        const was=wsOpen;wsOpen=false;clearInterval(pingTimer);
        if(!was&&!stateLoaded)request('state').catch(e=>{lastError='서버에 연결할 수 없어요';renderStatus();});
        renderStatus();onConnectionChange();scheduleReconnect();
      };
      socket.onerror=()=>{};
    }
    // Rounds whose answer never arrived are voided on the server once it is reachable again.
    const pendingCancels=()=>{const list=load('roulette-pending-cancels',[]);return Array.isArray(list)?list:[];};
    function queueCancel(requestId){const list=pendingCancels();if(!list.includes(requestId))list.push(requestId);save('roulette-pending-cancels',list.slice(-50));}
    let flushing=false;
    async function flushCancels(){
      if(flushing)return;flushing=true;
      try{
        for(const requestId of pendingCancels()){
          try{
            const result=await request('cancel',{method:'POST',body:{requestId}});
            save('roulette-pending-cancels',pendingCancels().filter(x=>x!==requestId));
            if(result?.reverted)showWarning(`연결이 끊겼던 회차의 '${result.prize}' 지급을 서버에서 되돌렸어요(재고 1개 복구).`);
          }catch(e){if(e.status===0)break;save('roulette-pending-cancels',pendingCancels().filter(x=>x!==requestId));}
        }
      }finally{flushing=false;}
    }
    async function seedIfEmpty(state){
      if(state.initialized||seeding)return;
      seeding=true;
      try{
        let rows;
        try{
          const response=await fetch('./보상명단.txt',{cache:'no-store'});
          if(!response.ok)throw new Error('HTTP '+response.status);
          rows=Stock.parseRewardText(await response.text());
        }catch(_){rows=Stock.normalizeInventory(DEFAULT_ROWS.map(r=>({...r,issued:0})));}
        await request('init',{method:'POST',body:{rows,source:'기본 명단(보상명단.txt)'}});
      }catch(_){}finally{seeding=false;}
    }
    function markLoaded(state){stateLoaded=true;seedIfEmpty(state);}
    function updateConfig(next){
      Object.assign(cfg,next);cfg.room=cleanRoom(cfg.room)||'main';
      save('roulette-room',cfg.room);save('roulette-server',cfg.server);save('roulette-device',cfg.device);
      stateLoaded=false;serverVersion=-1;lastError='';retry=0;connect();
    }
    function shareLink(){
      const q=new URLSearchParams();
      if(cfg.server&&cfg.server!==location.origin)q.set('server',cfg.server);
      if(cfg.room!=='main')q.set('room',cfg.room);
      const text=q.toString();
      return location.origin+location.pathname+(text?'?'+text:'');
    }
    try{localStorage.removeItem('roulette-key');}catch(_){} // older versions kept the code on the device
    let lockTimer=null;
    function setKey(key){
      cfg.key=key;clearTimeout(lockTimer);lockTimer=key?setTimeout(()=>setKey(''),600000):null;
      renderAdmin();
    }
    // Ask the server whether the code is right.
    async function unlock(code){
      const before=cfg.key;cfg.key=code;
      try{await request('check',{timeoutMs:6000});setKey(code);}catch(e){cfg.key=before;throw e;}
    }
    // Prize/stock/record changes need the operator code; ask for it if it was not typed in the panel yet.
    async function adminRequest(path,opts={}){
      for(let attempt=0;;attempt++){
        if(!cfg.key){
          const typed=(prompt(attempt?'관리자 코드가 맞지 않아요. 다시 넣어 주세요.':'관리자 코드를 넣어 주세요.')||'').trim();
          if(!typed){const e=new Error('관리자 코드를 넣지 않아 취소했어요.');e.status=-1;e.code='no-key';throw e;}
          cfg.key=typed;
        }
        try{const data=await request(path,opts);setKey(cfg.key);return data;}
        catch(e){if(e.status===401){setKey('');if(attempt<2)continue;}throw e;}
      }
    }
    return {cfg,request,adminRequest,unlock,setKey,connect,ready,renderStatus,queueCancel,flushCancels,markLoaded,updateConfig,shareLink};
  })();
  function renderAdmin(){
    const open=!!Shared.cfg.key;
    $('adminForm').hidden=open;$('adminTools').hidden=!open;$('editBtn').hidden=!open;
    $('adminNote').classList.remove('invalid');
    $('adminNote').textContent=open?'✓ 확인됐어요. 10분 동안 쓰지 않으면 저절로 잠겨요.':'코드를 넣으면 경품 목록과 수량을 고치거나 재고를 처음으로 되돌릴 수 있어요.';
  }
  function myLastRecord(){return history.find(r=>r.device===Shared.cfg.device)||null;}
  function onConnectionChange(){
    if(game.state==='ready'&&!pendingReveal&&!isTesting)setHeadline('ready');
  }
  function slotsFor(bonus){
    let slots=Stock.available(inventory).filter(item=>!bonus||item.name.trim()!=='한 번 더');
    if(bonus&&!slots.length)slots=Stock.available(inventory);
    return slots;
  }
  const slotKey=list=>list.map(r=>r.id+'|'+r.name+'|'+r.grade).join(',');
  function applyServerState(state){
    if(!state||!Array.isArray(state.inventory))return;
    if(state.version<serverVersion)return; // out-of-order message
    serverVersion=state.version;
    try{inventory=Stock.normalizeInventory(state.inventory);}catch(_){inventory=[];}
    history=Array.isArray(state.history)?state.history:[];
    drawMode=state.drawMode==='grade'?'grade':'stock';
    quotaMode=state.quotaMode!==false;
    blockSize=Number.isInteger(state.blockSize)?state.blockSize:120;
    quotaInfo=quotaMode&&state.quota&&typeof state.quota==='object'?state.quota:null;
    serverScreens=Number(state.screens)||0;
    rewardSource=state.initialized?`공유 서버 · ${state.source||'명단'} · ${quotaMode?quotaLabel():MODE_LABELS[drawMode]}`:'공유 서버 · 기본 명단 준비 중';
    Shared.markLoaded(state);
    renderPrizes();renderHistory();Shared.renderStatus();
    // Between rounds, the wheel follows the shared stock (e.g. another roulette took the last one).
    const idle=game.state==='ready'&&!pendingReveal&&!isTesting&&!drawInFlight&&$('editOverlay').hidden&&!(manualPointer&&manualPointer.active);
    if(idle){
      const next=slotsFor(bonusRound);
      if(slotKey(next)!==slotKey(roundSlots)){
        const angle=game.angle;roundSlots=next;game.reset(Math.max(1,roundSlots.length));game.angle=angle;
        drawWheel();
        showWarning(!roundSlots.length?'모든 경품이 소진되었습니다. 운영 → 상품·재고 관리에서 수량을 추가하세요.':'');
      }
      setHeadline('ready');
    }
  }
  function newRequestId(){
    const bytes=new Uint8Array(12);crypto.getRandomValues(bytes);
    return 'q'+Date.now().toString(36)+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  }
  // Ask the server for this round's prize. Retries reuse the same requestId, so a retry can
  // never take a second prize. If no answer arrives, the round is voided everywhere.
  async function requestServerDraw(){
    const requestId=newRequestId(),slots=roundSlots.slice(),deadline=performance.now()+9000;
    const token={requestId};drawInFlight=token;
    const body={requestId,peak:game.peakPower,slotIds:slots.map(r=>r.id),device:Shared.cfg.device,shakes:game.roundShakes,manual:game.manual};
    let result=null,fatal=null;
    while(!result&&!fatal&&performance.now()<deadline){
      try{result=await Shared.request('draw',{method:'POST',body,timeoutMs:Math.max(800,Math.min(3500,deadline-performance.now()))});}
      catch(error){
        if(error.status>=400&&error.status<500)fatal=error;
        else await new Promise(r=>setTimeout(r,500));
      }
    }
    if(drawInFlight!==token)return;
    drawInFlight=null;
    if(result&&result.ok){
      const index=slots.findIndex(r=>r.id===result.prizeId);
      if(index>=0&&game.resolveChoice(index,performance.now())){lastDraw={...result,requestId};return;}
      // Should not happen: the server only picks from this wheel's slots. Void to be safe.
      Shared.queueCancel(requestId);Shared.flushCancels();
      game.cancelChoice();nextRound();showWarning('룰렛 화면과 서버 결과가 맞지 않아 이번 회차를 취소했어요. 상품은 지급되지 않았어요.');
      return;
    }
    game.cancelChoice();
    if(result&&!result.ok){nextRound();showWarning(result.message||'이번 회차는 무효예요. 다시 돌려 주세요.');return;}
    if(fatal){nextRound();showWarning('서버가 추첨을 거절했어요: '+fatal.message);return;}
    Shared.queueCancel(requestId);Shared.flushCancels(); // retried again on reconnect if this fails
    nextRound();
    showWarning('서버 응답이 없어 이번 회차는 무효예요. 상품은 지급되지 않았어요. 연결이 돌아오면 다시 흔들어 주세요.');
  }
  function setOperator(open){
    presentation=!open;
    document.body.classList.toggle('presentation-mode',presentation);
    document.body.classList.toggle('drawer-open',open);
    $('operatorBackdrop').hidden=!open;
    $('presentBtn').textContent=open?'✕ 닫기':'⚙ 운영';
    $('presentBtn').setAttribute('aria-expanded',String(open));
    save('capsule-stage-v3',presentation);
    requestAnimationFrame(resizeCanvas);
  }
  function burst(){
    const element=$('stageBurst');element.classList.remove('boom');
    void element.offsetWidth;element.classList.add('boom');
  }
  function stopBleWatchdog(){if(bleWatchdog!==null)clearInterval(bleWatchdog);bleWatchdog=null;$('bleLive').hidden=true;$('bleDiagnostics').textContent='미연결 · 캡슐 연결 후 X/Y/Z 수치가 변하는지 확인하세요.';}
  function updateBleFeedback(){
    if(!connected()){stopBleWatchdog();return;}
    const now=performance.now(),age=now-bleLastPacketAt;
    $('bleLive').hidden=false;
    const windowSeconds=Math.max(.1,(now-bleRateAt)/1000);
    bleRate=Math.round((blePackets-bleRateCount)/windowSeconds);
    bleRateCount=blePackets;bleRateAt=now;
    $('bleLive').textContent=blePackets===0?'센서 수신 대기':age<1800?`✓ 센서 ${bleRate}회/초`:'⚠ 센서 신호 없음';
    if((blePackets>0||deviceHadData)&&age>=STALL_MS){restartStalledLink();return;}
    if(blePackets===0&&!deviceHadData&&age>=2400&&(!bleStreamWarned||$('stageToast').hidden)){
      bleStreamWarned=true;
      showWarning('블루투스 연결은 되었지만 가속도 데이터가 도착하지 않습니다. 마이크로비트에 가속도 Bluetooth 서비스를 설치했는지 확인하세요.');
    }
    if(age<1800&&bleStreamWarned){bleStreamWarned=false;showWarning('');}
  }
  function startBleWatchdog(){
    stopBleWatchdog();blePackets=0;bleLastPacketAt=performance.now();bleRateAt=bleLastPacketAt;bleRateCount=0;bleRate=0;bleStreamWarned=false;
    $('bleLive').hidden=false;$('bleLive').textContent='센서 수신 대기';$('bleDiagnostics').textContent='블루투스 연결됨 · 센서 첫 데이터 대기 중';
    bleWatchdog=setInterval(updateBleFeedback,750);
  }
  function connected(){return !!device && !!device.gatt && device.gatt.connected && !!characteristic;}
  function connectionUi(){
    const linked=connected(),waiting=!linked&&reconnecting;
    $('connectionState').classList.toggle('connected',linked);
    $('connectionState').classList.toggle('reconnecting',waiting);
    $('connectionState').querySelector('span').textContent=linked?'무선 연결됨':waiting?(reconnectAttempt>1?`다시 연결 중… (${reconnectAttempt}번째)`:'다시 연결 중…'):'미연결';
    $('connectBtn').textContent=isConnecting?'연결 중…':linked?'✓ 연결됨 · 해제':waiting?'🔄 다시 연결 중 · 새로 고르기':'📶 마이크로비트 연결';
    $('connectBtn').disabled=isConnecting;
  }
  function setHeadline(phase){
    if(phase==='spinning'){
      $('mainTitle').innerHTML='더 흔들면 <em>더 빠르게!</em>';
      $('hint').textContent='흔드는 힘이 룰렛을 움직여요!';
      $('stageStatus').textContent='🎡 첫 1초는 자유롭게! 이후 3·2·1 카운트다운!';
    }else if(phase==='ready'&&!Shared.ready()){
      $('mainTitle').innerHTML='공유 서버에 <em>연결 중…</em>';
      $('hint').textContent='인터넷 연결을 확인해 주세요. 연결되면 바로 시작해요.';
      $('stageStatus').textContent='⏳ 서버와 연결되면 추첨을 시작할 수 있어요.';
    }else if(!roundSlots.length){
      $('mainTitle').innerHTML='오늘의 상품 <em>모두 소진!</em>';
      $('hint').textContent='운영 도구에서 상품 수량을 추가해 주세요.';
      $('stageStatus').textContent='🎁 상품 재고를 채우면 다시 시작할 수 있어요.';
    }else if(phase==='ready'){
      $('mainTitle').innerHTML='캡슐을 흔들어 <em>행운</em>을 돌려요!';
      $('hint').textContent=connected()?'캡슐을 두 번 이상 흔들어 시작해 주세요!':reconnecting?'마이크로비트에 다시 연결하는 중이에요. 잠시만 기다려 주세요.':'마이크로비트를 연결하고 캡슐을 흔들어 주세요.';
      $('stageStatus').textContent=connected()?'🟢 준비 완료! 흔들어 주세요!':reconnecting?'🔄 마이크로비트 다시 연결 중…':'연결 후 캡슐을 흔들면 시작!';
    }else{
      $('mainTitle').innerHTML='오늘도 <em>행운 폭발!</em>';
      $('hint').textContent='짜잔! 상품이 결정됐어요!';
      $('stageStatus').textContent='🎁 다음 참가자를 준비하세요!';
    }
  }
  function showReaction(text){
    const el=$('reaction');el.textContent=text;
    el.classList.remove('appear');void el.offsetWidth;el.classList.add('appear');
  }
  function renderPrizes(){
    const totals=Stock.counts(inventory);
    $('prizeCount').textContent=`${totals.active}/${totals.total}종 참여`;
    $('prizeSource').textContent=rewardSource;
    $('activeCount').textContent=`🎯 참여 중 ${totals.active}종`;
    $('issuedCount').textContent=`🎁 총 지급 ${totals.issued}개`;
    $('testBtn').disabled=isTesting||!totals.active;
    $('prizePills').replaceChildren();
    const fragment=document.createDocumentFragment();
    inventory.forEach((item,i)=>{
      const active=item.limit===null || item.issued<item.limit;
      const elt=document.createElement('div');elt.className='prize-pill'+(active?'':' exhausted');
      elt.title=active?item.name+' · '+(item.limit===null?'수량 무제한':`남은 ${item.limit-item.issued}개`):`${item.name} · 소진 완료`;
      const left=document.createElement('span');left.className='prize-name';
      const swatch=document.createElement('i');swatch.style.background=COLORS[i%COLORS.length];
      const label=document.createElement('span');label.textContent=`[${GRADE_NAMES[item.grade||5]}] ${item.name}`;
      left.append(swatch,label);
      const number=document.createElement('b');number.textContent=active?(item.limit===null?'∞':`${item.limit-item.issued}개`):'품절';
      elt.append(left,number);fragment.appendChild(elt);
    });
    $('prizePills').append(fragment);
  }
  function renderHistory(){
    const total=Stock.counts(inventory).issued;
    $('resultCount').textContent=total?`전체 ${total}회`:'';
    $('undoLast').disabled=!Shared.ready()||!myLastRecord();
    const frag=document.createDocumentFragment();
    if(!history.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='첫 번째 행운을 기다리는 중 ✨';frag.append(empty);}
    history.slice(0,10).forEach(x=>{
      const line=document.createElement('div');line.className='history-item';
      const label=document.createElement('b');label.textContent=`🎁 ${x.prize}`;
      const t=document.createElement('span');t.textContent=`${x.device||''} · `+new Date(x.time).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
      if(x.device===Shared.cfg.device)line.classList.add('mine');
      line.append(label,t);frag.append(line);
    });
    $('history').replaceChildren(frag);
  }
  function resizeCanvas(){
    const size=Math.max(2,Math.round(canvas.getBoundingClientRect().width));
    const ratio=Math.min(window.devicePixelRatio||1,2);
    if(canvasSize!==size||dpr!==ratio){canvasSize=size;dpr=ratio;canvas.width=Math.round(size*dpr);canvas.height=Math.round(size*dpr);lastDrawAngle=NaN;}
    const stageRect=$('wheelStage').getBoundingClientRect();
    const frameRect=frameEl.getBoundingClientRect();
    const localCx=(frameRect.left-stageRect.left)+(frameRect.width/2);
    const localCy=(frameRect.top-stageRect.top)+(frameRect.height/2);
    $('wheelStage').style.setProperty('--wheel-center-x', `${localCx}px`);
    $('wheelStage').style.setProperty('--wheel-center-y', `${localCy}px`);
    $('wheelStage').style.setProperty('--wheel-size', `${frameRect.width}px`);
    drawWheel();
  }
  function fitLabel(s,n){const max=n>12?5:n>9?7:n>7?9:12;const letters=Array.from(s);return letters.length>max?letters.slice(0,max-1).join('')+'…':s;}
  // Split a prize name into one or two balanced lines (prefer a space; long unspaced names split by letters).
  function labelLines(name){
    const full=String(name||'').replace(/\s+/gu,' ').trim();
    const words=full.split(' ');
    if(words.length>1){
      let best=null;
      for(let i=1;i<words.length;i++){
        const a=words.slice(0,i).join(' '),b=words.slice(i).join(' ');
        const score=Math.max(Array.from(a).length,Array.from(b).length);
        if(!best||score<best.score)best={score,lines:[a,b]};
      }
      return best.lines;
    }
    const letters=Array.from(full);
    if(letters.length<=6)return [full];
    const half=Math.ceil(letters.length/2);
    return [letters.slice(0,half).join(''),letters.slice(half).join('')];
  }
  // Wheel slot geometry shared by the picture and the name (all distances from the wheel centre).
  const LABEL_FAMILY='system-ui,"Apple SD Gothic Neo","Malgun Gothic",sans-serif';
  function slotGeometry(step,r){
    const half=step/2,iconDist=r*.69;
    const badge=Math.min(r*.165,iconDist*Math.sin(half)*.8);
    const firstDist=iconDist-badge-Math.max(4,canvasSize*.012);
    return {half,iconDist,badge,firstDist,widthAt:d=>Math.max(8,2*d*Math.tan(half)*.86)};
  }
  function labelWidth(lines,size){ctx.font=`900 ${size}px ${LABEL_FAMILY}`;return Math.max(...lines.map(t=>ctx.measureText(t).width));}
  function labelFits(lines,size,g){
    const w=labelWidth(lines,size);
    const inner=g.firstDist-size*.5-(lines.length-1)*size*1.12;
    return w>0&&w<=g.widthAt(inner)+.5;
  }
  // Largest size (up to base) at which these lines fit the slot.
  function largestFit(lines,base,g){
    let size=base;
    for(let k=0;k<4;k++){
      const w=labelWidth(lines,size);if(!(w>0))return base;
      const inner=g.firstDist-size*.5-(lines.length-1)*size*1.12;
      size=Math.min(base,size*g.widthAt(inner)/w);
    }
    return size;
  }
  function labelOptions(name,length){
    const full=String(name||'').replace(/\s+/gu,' ').trim();
    const options=[[full]];
    if(length<=12){const two=labelLines(full);if(two.length===2)options.push(two);}
    return options;
  }
  // One font size for every slot so the wheel reads evenly; very long names wrap or shorten instead.
  function wheelLabelSize(items,step,r,length){
    const base=Math.max(10,Math.round(canvasSize*(length>=14?.022:length>=10?.025:.029)));
    const minFont=Math.max(9,Math.round(canvasSize*.017));
    const g=slotGeometry(step,r);
    let size=base;
    items.forEach(item=>{
      const best=Math.max(...labelOptions(item.name,length).map(lines=>largestFit(lines,base,g)));
      size=Math.min(size,Math.max(minFont,best));
    });
    return Math.max(minFont,Math.floor(size));
  }
  // One wheel slot: the prize picture on a cream badge toward the rim, the name smaller beneath it.
  // "Up" in the slot points at the rim, so the slot under the pointer reads upright.
  function drawSlotFace(item,middle,step,center,r,length,size){
    const g=slotGeometry(step,r),{iconDist,badge,firstDist}=g;
    ctx.save();
    ctx.translate(center,center);ctx.rotate(middle+Math.PI/2);
    ctx.save();
    ctx.shadowColor='rgba(35,13,73,.35)';ctx.shadowBlur=badge*.35;ctx.shadowOffsetY=badge*.08;
    ctx.beginPath();ctx.arc(0,-iconDist,badge,0,TAU);ctx.fillStyle='#fffaf0';ctx.fill();
    ctx.restore();
    ctx.beginPath();ctx.arc(0,-iconDist,badge,0,TAU);ctx.lineWidth=Math.max(1.5,badge*.07);ctx.strokeStyle='#ffffffd9';ctx.stroke();
    const img=window.PrizeIcons?window.PrizeIcons.image(item.name,()=>drawWheel()):null;
    if(img){const s=badge*1.5;ctx.drawImage(img,-s/2,-iconDist-s/2,s,s);}
    const options=labelOptions(item.name,length);
    const lines=options.find(l=>labelFits(l,size,g))||[fitLabel(options[0][0],length)];
    ctx.font=`900 ${size}px ${LABEL_FAMILY}`;
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';ctx.lineWidth=Math.max(2,size*.22);
    lines.forEach((line,j)=>{
      const d=firstDist-size*.5-j*size*1.12;
      const maxWidth=g.widthAt(d);
      ctx.strokeStyle='#230d4980';ctx.strokeText(line,0,-d,maxWidth);
      ctx.fillStyle='#fffdf4';ctx.fillText(line,0,-d,maxWidth);
    });
    ctx.restore();
  }
  function drawWheel(){
    if(!canvasSize)return;
    const center=canvasSize/2,r=canvasSize*.446,rim=canvasSize*.484;
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,canvasSize,canvasSize);
    const gold=ctx.createLinearGradient(0,0,canvasSize,canvasSize);
    gold.addColorStop(0,'#fff4bc');gold.addColorStop(.35,'#d78d3c');gold.addColorStop(.7,'#ffe49a');gold.addColorStop(1,'#a86230');
    ctx.beginPath();ctx.arc(center,center,rim,0,TAU);ctx.fillStyle=gold;ctx.fill();
    ctx.beginPath();ctx.arc(center,center,rim*.962,0,TAU);ctx.fillStyle='#392453';ctx.fill();
    const length=roundSlots.length;
    if(length){
      const visualCount=length===1?8:length;
      const step=TAU/visualCount;
      const visualSlots=length===1?Array(8).fill(roundSlots[0]):roundSlots;
      const labelSize=length>1?wheelLabelSize(visualSlots,step,r,length):0;
      visualSlots.forEach((item,i)=>{
        const start=-Math.PI/2-step/2+i*step;
        ctx.beginPath();ctx.moveTo(center,center);ctx.arc(center,center,r,start,start+step);ctx.closePath();
        const originalIndex=inventory.findIndex(p=>p.id===item.id);
        ctx.fillStyle=COLORS[((originalIndex>=0?originalIndex:i)+(length===1?i%4:0))%COLORS.length];ctx.fill();
        ctx.lineWidth=Math.max(2,canvasSize*.004);ctx.strokeStyle='#ffffffbe';ctx.stroke();
        if(length===1){
          const middle=start+step/2;
          ctx.fillStyle='#fff6c2';ctx.font=`900 ${Math.round(canvasSize*.08)}px system-ui`;
          ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('✦',center+Math.cos(middle)*r*.7,center+Math.sin(middle)*r*.7);
          return;
        }
        drawSlotFace(item,start+step/2,step,center,r,length,labelSize);
      });
    }else{
      ctx.beginPath();ctx.arc(center,center,r,0,TAU);ctx.fillStyle='#62547e';ctx.fill();
      ctx.fillStyle='#fff3c1';ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=`900 ${canvasSize*.06}px system-ui`;
      ctx.fillText('상품 소진',center,center-canvasSize*.12);
      ctx.font=`600 ${canvasSize*.03}px system-ui`;ctx.fillText('재고를 추가해 주세요',center,center+canvasSize*.15);
    }
    ctx.beginPath();ctx.arc(center,center,r,0,TAU);ctx.lineWidth=Math.max(3,canvasSize*.008);ctx.strokeStyle='#fff7d9';ctx.stroke();
    for(let i=0;i<36;i++){
      const a=i/36*TAU,rr=rim*.98;
      ctx.beginPath();ctx.arc(center+Math.cos(a)*rr,center+Math.sin(a)*rr,Math.max(2,canvasSize*.006),0,TAU);
      ctx.fillStyle=i%2===0?'#fff7d9':'#ffdc75';ctx.fill();
    }
    ctx.beginPath();ctx.arc(center,center,canvasSize*.1,0,TAU);ctx.fillStyle='#f2e5fc';ctx.fill();
    canvas.style.transform=`rotate(${game.angle}rad)`;
    lastDrawAngle=game.angle;
    document.querySelector('.wheel-hub').hidden=!length;
    $('singlePrizeBanner').hidden=length!==1;
    if(length===1)$('singlePrizeName').textContent=roundSlots[0].name;
  }
  // Cached once. The stage gauge is driven by the SAME velocity as the actual wheel.
  const towerSegments=Array.from(document.querySelectorAll('#speedTowerBars i'));
  let towerLevel=-1,towerText='';
  function renderSpeedTower(){
    const isSpinning=game.state==='spinning'||game.state==='decelerating';
    const power=isSpinning?Math.round(clamp(game.velocity/40,0,1)*100):0;
    const level=isSpinning?Math.min(12,Math.ceil(power/100*12)):0;
    if(level!==towerLevel){
      towerLevel=level;
      towerSegments.forEach((bar,i)=>bar.classList.toggle('lit',i<level));
      $('speedTower').classList.toggle('turbo',level>=10);
    }
    const word=power>=86?'MAX POWER!':power>=65?'TURBO!':power>=40?'FAST!':power>=15?'GO!':isSpinning?'START!':'READY';
    const nextText=power+'|'+word;
    if(nextText!==towerText){
      towerText=nextText;
      $('speedTowerValue').textContent=String(power);
      $('speedTowerWord').textContent=word;
      $('speedTower').setAttribute('aria-valuenow',String(power));
      $('speedTower').setAttribute('aria-valuetext',word+' '+power+'%');
    }
  }
  function refreshLive(now){
    if(now-lastUiAt<75)return;lastUiAt=now;
    $('shakeCount').innerHTML=game.manual?'<span>드래그</span>':`${game.roundShakes}<span>회</span>`;
    $('speedText').innerHTML=`${(game.velocity/TAU).toFixed(1)}<span>바퀴/초</span>`;
    const current=game.detector.lastReport;
    const elapsed=now-game.lastMotion;
    const factor=game.state==='spinning'?clamp(1-(elapsed-110)/450,0,1):0;
    const intensity=game.manual&&game.state==='spinning'?game.peakPower:current && game.state==='spinning'?Math.round(clamp(current.intensity*57,0,100)*factor):0;
    $('intensityLabel').textContent=`${intensity}%`;
    $('intensityBar').style.width=`${intensity}%`;
    renderSpeedTower();
    if(game.state==='spinning'){
      const elapsed=Math.max(0,now-game.startedAt);
      const timer=$('shakeTimer');
      // Only the final three seconds display 3, 2, 1 and play an impact.
      // e.g., 4s: blank 1s + 3/2/1; 5s: blank 2s + 3/2/1.
      // Each countdown numeral triggers exactly one hit, even on slow frames.
      if(elapsed<game.maxShakeMs-3000){
        timer.hidden=true;
      }else{
        const seconds=Math.max(1,Math.min(3,Math.ceil((game.maxShakeMs-elapsed)/1000)));
        if(lastCountdownSecond!==seconds){
          lastCountdownSecond=seconds;
          timer.classList.remove('beat');void timer.offsetWidth;timer.classList.add('beat');
          // One percussion hit per newly shown integer; no repeats per frame.
          audio.play('countdown',.77+(3-seconds)*.045,1.0-(3-seconds)*.045);
        }
        timer.textContent=String(seconds);
        timer.hidden=false;
      }
    }else if(game.state==='decelerating'){
      $('shakeTimer').textContent='빙글~';$('shakeTimer').hidden=game.brakeTriggered || game.decelMs<2000;
    }else{$('shakeTimer').hidden=true;}
    $('peakSpeed').textContent=String(game.peakPower||0);
  }
  function cancelTimers(){if(autoTimer!==null)clearTimeout(autoTimer);autoTimer=null;if(countdownTimer!==null)clearInterval(countdownTimer);countdownTimer=null;if(stingerTimer!==null)clearTimeout(stingerTimer);stingerTimer=null;if(legendTimer!==null)clearTimeout(legendTimer);legendTimer=null;}
  function clearTest(){if(testTimer!==null)clearInterval(testTimer);testTimer=null;isTesting=false;$('testBtn').disabled=!roundSlots.length;}
  function nextRound(){
    if(pendingReveal||drawInFlight)return;
    $('nextBtn').disabled=false;
    cancelTimers();clearTest();manualPointer=null;$('resultOverlay').hidden=true;
    $('resultOverlay').classList.remove('is-legendary','legend-intro','legend-revealed');$('legendSequence').hidden=true;
    bonusRound=bonusQueued;
    bonusQueued=false;
    roundSlots=slotsFor(bonusRound);
    if(bonusRound && !roundSlots.some(item=>item.name.trim()!=='한 번 더'))bonusRound=false;
    game.reset(Math.max(1,roundSlots.length));
    game.decelMs=260;lastDraw=null;
    game.onChoose=peak=>{
      if(demoRound){
        // Practice rounds stay on this device and never touch the shared stock.
        // In 'N번마다 개수' mode practice follows what is left in the current block (nothing is used up).
        const selected=(quotaMode&&quotaInfo&&window.RouletteCore.chooseByQuota(roundSlots,peak,secureRandom,quotaInfo.left))
          ||window.RouletteCore.chooseReward(roundSlots,peak,secureRandom,drawMode);
        return roundSlots.findIndex(row=>row.id===selected.id);
      }
      requestServerDraw();
      return PENDING;
    };
    // Public starting position is randomized BEFORE the player shakes, never after a prize is picked.
    game.angle=secureRandom()*TAU;
    demoRound=false;revealed=false;lastPlayedShake=0;lastPowerTier=0;lastPowerMessage=0;lastPointed=-1;lastCountdownSecond=null;
    $('wheelStage').classList.remove('is-spinning','is-fast','is-turbo','is-finishing','comic-braking','is-coasting');
    $('comboBadge').hidden=true;$('reaction').textContent='';$('shakeTimer').hidden=true;
    showWarning(!roundSlots.length&&Shared.ready()?'모든 경품이 소진되었거나 명단이 비었습니다. 운영 → 상품·재고 관리에서 수량을 추가하세요.':'');
    setHeadline('ready');
    if(bonusRound && roundSlots.length){
      $('mainTitle').innerHTML='보너스 한 판! <em>한 번 더!</em>';
      $('hint').textContent='같은 참가자가 캡슐을 다시 흔들어요!';
      $('stageStatus').textContent='✨ 보너스 찬스! 다시 흔들어 주세요!';
    }
    drawWheel();refreshLive(performance.now()+100);renderPrizes();
  }
  function confetti(legendary=false){
    const frag=document.createDocumentFragment(),palette=legendary?['#fae8b2','#e5b95e','#fff9d8','#c9953a']:['#ffcf60','#ff81be','#64e8d0','#b9a0ff','#ffffff'];
    const count=legendary?(window.innerWidth<640?28:45):(window.innerWidth<640?65:110);
    for(let i=0;i<count;i++){
      const piece=document.createElement('span');piece.className='confetti';
      piece.style.left=`${Math.random()*100}%`;piece.style.background=palette[i%palette.length];
      piece.style.animationDelay=`${Math.random()*.6}s`;piece.style.animationDuration=`${2+Math.random()*1.6}s`;
      piece.style.setProperty('--drift',`${(Math.random()-.5)*290}px`);
      piece.style.setProperty('--turn',`${(Math.random()-.5)*1020}deg`);
      frag.append(piece);
    }
    $('confetti').replaceChildren(frag);
  }
  function beginResultNextTimer(bonus){
    $('countdown').hidden=!autoNext;
    $('overlayNext').textContent=bonus?'같은 참가자 다시 돌리기':'다음 참가자 ↻';
    if(!autoNext)return;
    const seconds=bonus?5:3,deadline=Date.now()+seconds*1000;
    countdownTimer=setInterval(()=>{
      $('countdown').textContent=bonus?`${Math.max(0,Math.ceil((deadline-Date.now())/1000))}초 후 같은 참가자 재도전`:`${Math.max(0,Math.ceil((deadline-Date.now())/1000))}초 후 자동으로 다음 차례`;
    },250);
    $('countdown').textContent=bonus?'5초 후 같은 참가자 재도전':'3초 후 자동으로 다음 차례';
    autoTimer=setTimeout(nextRound,seconds*1000);
  }
  // Fit the complete prize title into at most two centered lines. Prefer whitespace
  // boundaries and only split a single long unspaced word as a last resort.
  let prizeNameToDisplay='';
  function fitResultPrizeName(source){
    const el=$('wonPrize');
    const full=String(source||'').replace(/\s+/gu,' ').trim()||'상품';
    el.setAttribute('aria-label',`당첨 상품: ${full}`);
    el.title=full;
    el.style.removeProperty('--prize-font');
    const natural=parseFloat(getComputedStyle(el).fontSize)||42;
    const font=getComputedStyle(el);
    const words=full.split(' ');
    const candidates=[[full]];
    for(let i=1;i<words.length;i++)candidates.push([words.slice(0,i).join(' '),words.slice(i).join(' ')]);
    // When a single unspaced item cannot fit, allow an emergency two-line
    // grapheme split rather than clipping it mid-character.
    if(words.length===1){
      const glyphs=typeof Intl!=='undefined'&&Intl.Segmenter
        ?Array.from(new Intl.Segmenter('ko',{granularity:'grapheme'}).segment(full),part=>part.segment)
        :Array.from(full);
      if(glyphs.length>1){
        for(let i=1;i<glyphs.length;i++)candidates.push([glyphs.slice(0,i).join(''),glyphs.slice(i).join('')]);
      }
    }
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d');
    const ordered=(size)=>{
      if(!ctx)return candidates;
      ctx.font=`${font.fontWeight} ${size}px ${font.fontFamily}`;
      const measure=t=>ctx.measureText(t).width;
      // One line only when it really fits; otherwise balance two word groups.
      return [candidates[0],...candidates.slice(1).sort((a,b)=>
        Math.max(...a.map(measure))-Math.max(...b.map(measure))||
        Math.abs(measure(a[0])-measure(a[1]))-Math.abs(measure(b[0])-measure(b[1])))];
    };
    function mount(lines,size){
      el.style.setProperty('--prize-font',`${size}px`);
      el.replaceChildren(...lines.map(line=>{
        const span=document.createElement('span');span.className='prize-line';span.textContent=line;return span;
      }));
      el.dataset.lines=String(lines.length);
      return Array.from(el.children).every(span=>span.scrollWidth<=span.clientWidth+1);
    }
    let didFit=false;
    // The font only gets smaller if neither a one-line nor a balanced two-line
    // layout can fit; no line may exceed the card interior width.
    for(let size=natural;size>=11;size-=.75){
      for(const candidate of ordered(size)){
        if(mount(candidate,size)){didFit=true;break;}
      }
      if(didFit)break;
    }
    if(!didFit){
      const best=ordered(11).at(1)||candidates[0];
      mount(best,11);
      el.classList.add('prize-fit-limit');
    }else el.classList.remove('prize-fit-limit');
  }
  let prizeResizeRaf=0;
  window.addEventListener('resize',()=>{
    if($('resultOverlay').hidden||!prizeNameToDisplay)return;
    cancelAnimationFrame(prizeResizeRaf);
    prizeResizeRaf=requestAnimationFrame(()=>fitResultPrizeName(prizeNameToDisplay));
  });
  function finishRound(){
    pendingReveal=false;
    $('nextBtn').disabled=false;
    const prize=roundSlots[game.resultIndex];
    if(!prize){showWarning('상품 정보가 올바르지 않아 이번 회차는 취소되었습니다.');nextRound();return;}
    if(!demoRound && (!lastDraw || lastDraw.prizeId!==prize.id)){
      // The server already recorded the win; a mismatch here means the screen is out of sync.
      if(lastDraw){Shared.queueCancel(lastDraw.requestId);Shared.flushCancels();}
      nextRound();showWarning('서버 결과를 확인할 수 없어 이번 회차를 취소했습니다. 상품은 지급되지 않았어요.');return;
    }
    const soldOut=!demoRound && !!lastDraw.soldOut;
    const bonus=!demoRound && !bonusRound && prize.name.trim()==='한 번 더'
      && roundSlots.some(item=>item.name.trim()!=='한 번 더');
    bonusQueued=bonus;
    const legendary=Number(prize.grade)===1;
    const cinematic=legendary && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const subtitles=['운이 좋으셨는데요? 👀','쉿! 행운이 편을 들어줬어요 🤫','와우! 오늘 주인공 등장! ⭐','흔들기의 승리! 💪','룰렛도 깜짝 놀란 결과! 🥳'];
    $('resultTitle').textContent=legendary?'1등급 당첨!':bonus?'한 번 더! 보너스 찬스!':'짜잔! 당첨입니다!';
    $('resultSubtitle').textContent=legendary?'오직 특별한 순간에 만나는 보상':bonus?'행운의 룰렛이 한 판 더 선물했어요! 🎉':subtitles[history.length%subtitles.length];
    $('resultCard').querySelector('.result-kicker').textContent=legendary?'TOP PRIZE · 1등급':'LUCKY WINNER!';
    const star=$('resultCard').querySelector('.result-star');
    if(window.PrizeIcons){
      const pic=document.createElement('img');pic.className='result-prize-img';pic.alt='';pic.src=window.PrizeIcons.urlFor(prize.name);
      star.classList.add('has-picture');star.replaceChildren(pic);
    }else{star.classList.remove('has-picture');star.textContent=legendary?'✦':'🎉';}
    prizeNameToDisplay=prize.name; // Keep the full accessible original name for responsive refitting.
    $('resultDetails').textContent=`${GRADE_NAMES[prize.grade||5]} · 최고 속도 ${game.peakPower}%`+(demoRound?' · 🧪 연습 회차(재고 차감 없음)':bonus?' · 🎡 같은 참가자 보너스 찬스':game.manual?' · 손으로 돌리기':` · ${game.roundShakes}번 흔들기`);
    $('soldOutNote').hidden=!soldOut;
    const overlay=$('resultOverlay'),card=$('resultCard');
    cancelTimers();
    overlay.hidden=false;
    overlay.classList.toggle('is-legendary',legendary);
    overlay.classList.toggle('legend-intro',cinematic);
    overlay.classList.toggle('legend-revealed',legendary&&!cinematic);
    $('legendSequence').hidden=!cinematic;
    // Measure only once the overlay has a real width; hidden elements report 0px.
    fitResultPrizeName(prizeNameToDisplay);
    card.classList.remove('pop-in');
    $('wheelStage').classList.remove('is-spinning','is-fast','is-turbo','is-finishing','comic-braking','is-coasting');
    $('comboBadge').hidden=true;
    setHeadline('result');burst();clearTest();
    const showPrize=()=>{
      if(overlay.hidden||game.state!=='result')return;
      overlay.classList.remove('legend-intro');
      if(legendary)overlay.classList.add('legend-revealed');
      void card.offsetWidth;card.classList.add('pop-in');
      confetti(legendary);
      audio.play('win',legendary?.65:1);
      if(soldOut)stingerTimer=setTimeout(()=>audio.play('soldout',.48),1250);
      beginResultNextTimer(bonus);
    };
    if(cinematic){
      audio.play('legendary',.9);
      legendTimer=setTimeout(()=>{legendTimer=null;showPrize();},1550);
    }else showPrize();
  }
  function onSample(x,y,z,now=performance.now()){
    if(!$('editOverlay').hidden||game.manual||game.state==='result'||!roundSlots.length)return;
    if(!demoRound&&!Shared.ready()&&game.state==='ready')return; // no real draws while offline
    const previousState=game.state,previousShakes=game.roundShakes;
    const report=game.sample(x,y,z,now);
    if(!report)return;
    if(previousState==='ready'&&game.state==='spinning'){
      soundTestToken++;
      setHeadline('spinning');$('wheelStage').classList.add('is-spinning');
      showReaction(demoRound?'연습도 실전처럼!':'좋아, 템포 올려!');burst();audio.play('start',.8);
      if(demoRound)$('stageStatus').textContent='🧪 연습 중! 당첨되어도 재고는 그대로예요';
    }
    if(game.state!=='spinning')return;
    if(game.roundShakes>previousShakes && now-lastPlayedShake>135){
      lastPlayedShake=now;audio.play('shake',.24);
      const shake=game.roundShakes;
      if(shake>=3){
        $('comboBadge').hidden=false;
        $('comboBadge').querySelector('span').textContent=String(shake);
        $('comboBadge').classList.remove('pop');void $('comboBadge').offsetWidth;$('comboBadge').classList.add('pop');
      }
    }
    const newTier=game.velocity>31?3:game.velocity>23?2:game.velocity>13?1:0;
    if(newTier>lastPowerTier && now-lastPowerMessage>550){
      lastPowerTier=newTier;lastPowerMessage=now;
      const words=['','속도 상승 ↑','좋아, 한 단계 더!','최고 출력! 지금이야!'];
      showReaction(words[newTier]);if(newTier>=2)audio.play('boost',.55);
    }
    if(report.active){
      revealed=false;$('wheelStage').classList.remove('is-finishing');
    }
  }
  // Drag the wheel itself (no extra button). Starting angle cannot influence the draw.
  const frameEl=document.querySelector('.wheel-frame');
  function pointerAngle(e){
    const r=frameEl.getBoundingClientRect(), cx=r.left+r.width/2,cy=r.top+r.height/2;
    if(Math.hypot(e.clientX-cx,e.clientY-cy)<r.width*.13)return null;
    return Math.atan2(e.clientY-cy,e.clientX-cx);
  }
  frameEl.addEventListener('pointerdown',e=>{
    if(e.button!==0||!roundSlots.length||game.state!=='ready'||isTesting||pendingReveal||drawInFlight||!$('editOverlay').hidden)return;
    if(!Shared.ready()){showWarning('공유 서버에 연결되지 않아 지금은 돌릴 수 없어요.');return;}
    const angle=pointerAngle(e);if(angle===null)return;
    manualPointer={id:e.pointerId,x:e.clientX,y:e.clientY,startAngle:angle,lastAngle:angle,active:false};
    try{frameEl.setPointerCapture(e.pointerId);}catch(_){}
    audio.unlock();
  });
  frameEl.addEventListener('pointermove',e=>{
    if(!manualPointer||manualPointer.id!==e.pointerId)return;
    const angle=pointerAngle(e);if(angle===null)return;
    const m=manualPointer,now=performance.now();
    if(!m.active){
      if(Math.hypot(e.clientX-m.x,e.clientY-m.y)<13)return;
      if(!game.beginManual(m.startAngle,now))return;
      m.active=true;
      soundTestToken++;
      setHeadline('spinning');$('wheelStage').classList.add('is-spinning');
      showReaction('손끝에서 스타트!');burst();audio.play('start',.8);
      $('stageStatus').textContent='🖐 드래그로 회전 중! 손을 떼면 당첨!';
    }
    e.preventDefault();
    if(game.state==='spinning'){
      game.moveManual(angle,now);
      if(now-lastPlayedShake>160){lastPlayedShake=now;audio.play('shake',.18);}
    }
    m.lastAngle=angle;
  });
  function startComicBrake(){
    if(game.brakeTriggered)return;
    game.brakeTriggered=true;
    const stage=$('wheelStage');
    stage.classList.remove('comic-braking');
    void stage.offsetWidth;
    stage.classList.add('comic-braking','is-finishing');
    $('reaction').classList.remove('appear');
    audio.play('brake',.95);
  }
  function startManualCoast(){
    $('wheelStage').classList.add('is-coasting');
    $('stageStatus').textContent='🎡 관성으로 빙글빙글… 곧 당첨!';
    showReaction('아직 회전 중…');
    // The short, full-speed brake fires immediately; a 2 s coast brakes near its end.
    if(game.decelMs<2000)startComicBrake();
  }
  function finishManualPointer(e){
    if(!manualPointer||manualPointer.id!==e.pointerId)return;
    const active=manualPointer.active;manualPointer=null;
    try{if(frameEl.hasPointerCapture(e.pointerId))frameEl.releasePointerCapture(e.pointerId);}catch(_){}
    if(active&&game.state==='spinning'){
      const now=performance.now();
      // When the server is still deciding ('choosing'), the frame loop starts the coast later.
      if(game.endManual(now)===true){
        startManualCoast();
        revealed=true;
      }
    }
  }
  frameEl.addEventListener('pointerup',finishManualPointer);
  function cancelManualPointer(e){
    if(!manualPointer||manualPointer.id!==e.pointerId)return;
    const active=manualPointer.active;manualPointer=null;
    if(active&&game.state==='spinning'){nextRound();showWarning('터치가 중단되어 수동 회차를 취소했습니다. 상품은 지급하지 않았습니다.');}
  }
  frameEl.addEventListener('pointercancel',cancelManualPointer);
  frameEl.addEventListener('lostpointercapture',cancelManualPointer);
  function frame(now){
    const dt=clamp((now-lastFrameAt)/1000,0,.065);lastFrameAt=now;
    if(game.state==='spinning'||game.state==='decelerating'||game.state==='choosing'){
      const elapsed=now-game.lastMotion;
      if(game.state==='choosing'&&now-game.choosingStartedAt>700)$('stageStatus').textContent='🎲 공유 서버에서 결과 확인 중…';
      if(game.state==='decelerating'){
        if(!revealed){revealed=true;if(game.manual)startManualCoast();else startComicBrake();}
        if(game.manual && game.decelMs>=2000 && now-game.decelStartedAt>=game.decelMs-320)startComicBrake();
      }
      $('wheelStage').classList.toggle('is-fast',game.velocity>23&&elapsed<200);
      $('wheelStage').classList.toggle('is-turbo',game.velocity>33&&elapsed<200);
      $('wheelStage').style.setProperty('--spin-strength',String(clamp(game.velocity/40,0,1)));
      const result=game.tick(dt,now);
      if(result==='signal-lost'){
        nextRound();showWarning('가속도 신호가 끊겨 회차를 취소했습니다. 연결 상태를 확인해 주세요.');
      }else if(result==='decelerating'){
        $('wheelStage').classList.remove('is-turbo');
        startComicBrake();
      }else if(result===true){
        // Let visitors see the pointer settle on the exact sector before covering it with the win card.
        pendingReveal=true;
        $('testBtn').disabled=true;
        $('nextBtn').disabled=true;
        $('wheelStage').classList.remove('is-spinning','is-fast','is-turbo');
        $('wheelStage').classList.add('is-finishing');
        showReaction('행운이 멈춘 순간!');burst();
        $('stageStatus').textContent='🎁 당첨 상품 공개!';
        audio.play('tick',.72);
        finishRound();
      }
      else if(game.angle!==lastDrawAngle){
        canvas.style.transform=`rotate(${game.angle}rad)`;lastDrawAngle=game.angle;
        const pointed=winningIndex(game.angle,roundSlots.length===1?8:roundSlots.length);
        if(pointed!==lastPointed && now-lastTickAt>85){
          lastTickAt=now;lastPointed=pointed;audio.play('tick',.24);
          $('pointer').classList.remove('flick');void $('pointer').offsetWidth;$('pointer').classList.add('flick');
        }
      }
    }
    refreshLive(now);requestAnimationFrame(frame);
  }
  // ===== micro:bit Bluetooth link =====
  // A drop on a Whalebook usually comes from the radio (distance, weak batteries, many micro:bits
  // close together) or from the Chromebook dimming or sleeping. A drop no longer needs the device
  // chooser: we keep the chosen micro:bit and connect to it again on our own, waiting a little
  // longer after each failed try, until it answers or the retry budget runs out.
  const RECONNECT_DELAYS=[300,800,1500,2500,4000,6000,8000];
  const RECONNECT_MAX_DELAY=10000;
  const RECONNECT_BUDGET_MS=180000;  // live drop: keep trying for 3 minutes
  const RESTORE_BUDGET_MS=20000;     // after a page reload: a few quick tries only
  const STALL_MS=4000;               // data stopped while "connected": the link is dead, rebuild it
  const LINK_TIMEOUT_MS=15000;       // ChromeOS can hang on gatt.connect(); give up on that try
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  function withTimeout(promise,ms){
    let timer=null;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{const e=new Error('연결 시간 초과');e.name='TimeoutError';reject(e);},ms);});
    return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
  }
  function cleanupCharacteristic(){
    if(!characteristic)return;
    const previous=characteristic;characteristic=null;
    if(previous.removeEventListener)previous.removeEventListener('characteristicvaluechanged',onBleData);
    try{if(previous.stopNotifications)Promise.resolve(previous.stopNotifications()).catch(()=>{});}catch(_){}
  }
  async function openAccelerometer(dev,quiet){
    let last=null;
    for(let attempt=1;attempt<=2;attempt++){
      try{
        const server=dev.gatt.connected?dev.gatt:await dev.gatt.connect();
        await wait(250); // let ChromeOS finish service discovery
        return await server.getPrimaryService(SERVICE);
      }catch(error){
        last=error;
        // Connected but the service is missing: firmware problem, retrying will not help.
        if(error?.name==='NotFoundError'&&dev.gatt.connected)throw error;
        try{if(dev.gatt.connected)dev.gatt.disconnect();}catch(_){}
        if(attempt<2){if(!quiet)showWarning('마이크로비트 연결 재시도 중… (2/2)');await wait(800);}
      }
    }
    throw last;
  }
  // Opens the accelerometer stream on a micro:bit and returns its data characteristic.
  async function openLink(dev,quiet){
    const service=await openAccelerometer(dev,quiet);
    const data=await service.getCharacteristic(DATA);
    try{
      const period=await service.getCharacteristic(PERIOD);
      const value=new Uint8Array([20,0]); // little-endian uint16: 20ms, valid BLE accelerometer period
      if(period.writeValueWithResponse)await period.writeValueWithResponse(value);
      else await period.writeValue(value);
    }catch(_){/* Notification default period still works when period is read-only. */}
    data.addEventListener('characteristicvaluechanged',onBleData);
    try{await data.startNotifications();}
    catch(error){data.removeEventListener('characteristicvaluechanged',onBleData);throw error;}
    return data;
  }
  function dropUnusedLink(dev,data){
    try{data.removeEventListener('characteristicvaluechanged',onBleData);}catch(_){}
    try{Promise.resolve(data.stopNotifications&&data.stopNotifications()).catch(()=>{});}catch(_){}
    try{if(dev!==device&&dev.gatt.connected)dev.gatt.disconnect();}catch(_){}
  }
  function finishLink(dev,data){
    characteristic=data;
    // The listener is attached only once the link works, so our own retries never trigger it.
    dev.removeEventListener('gattserverdisconnected',onDisconnected);
    dev.addEventListener('gattserverdisconnected',onDisconnected);
    if(dev.id)save('roulette-microbit-id',dev.id);
    startBleWatchdog();holdWakeLock();
  }
  // Keep the screen on while a micro:bit is in use: a dimmed or sleeping Whalebook drops Bluetooth.
  async function holdWakeLock(){
    if(!navigator.wakeLock||wakeLock||document.hidden||!device)return;
    try{
      const lock=await navigator.wakeLock.request('screen');
      if(!device){lock.release().catch(()=>{});return;}
      wakeLock=lock;lock.addEventListener('release',()=>{if(wakeLock===lock)wakeLock=null;});
    }catch(_){/* not allowed here (e.g. battery saver); the link still works */}
  }
  function releaseWakeLock(){const lock=wakeLock;wakeLock=null;if(lock)lock.release().catch(()=>{});}
  function stopReconnect(){
    reconnecting=false;reconnectAttempt=0;linkGen++;
    if(reconnectTimer!==null)clearTimeout(reconnectTimer);reconnectTimer=null;
  }
  function scheduleBleReconnect(ms){
    if(reconnectTimer!==null)clearTimeout(reconnectTimer);
    reconnectTimer=setTimeout(tryReconnect,ms);
  }
  function startReconnect(budgetMs){
    if(reconnecting||!device)return;
    reconnecting=true;reconnectAttempt=0;reconnectDeadline=performance.now()+budgetMs;
    connectionUi();setHeadline(game.state);
    scheduleBleReconnect(RECONNECT_DELAYS[0]);
  }
  async function tryReconnect(){
    reconnectTimer=null;
    if(!reconnecting||!device)return;
    if(performance.now()>reconnectDeadline){
      stopReconnect();releaseWakeLock();
      showWarning('마이크로비트에 다시 연결하지 못했어요. 전원(배터리)을 확인하고 "마이크로비트 연결"을 눌러 주세요.');
      connectionUi();setHeadline(game.state);return;
    }
    const gen=++linkGen,dev=device;
    reconnectAttempt++;connectionUi();
    try{
      const data=await withTimeout(openLink(dev,true),LINK_TIMEOUT_MS);
      if(gen!==linkGen||!reconnecting||dev!==device){dropUnusedLink(dev,data);return;}
      reconnecting=false;reconnectAttempt=0;
      finishLink(dev,data);
      const message='✓ 마이크로비트에 다시 연결됐어요!';
      showWarning(message);
      setTimeout(()=>{if($('warning').textContent===message)showWarning('');},2500);
    }catch(error){
      if(gen!==linkGen||!reconnecting)return;
      try{if(dev.gatt.connected)dev.gatt.disconnect();}catch(_){}
      if(reconnectAttempt===4)showWarning('마이크로비트가 아직 응답하지 않아요. 캡슐을 웨일북 가까이 두고 전원(배터리)을 확인해 주세요. 계속 다시 연결하고 있어요.');
      scheduleBleReconnect(RECONNECT_DELAYS[reconnectAttempt]??RECONNECT_MAX_DELAY);
    }finally{if(gen===linkGen){connectionUi();setHeadline(game.state);}}
  }
  // Called when the link is gone for any reason (radio drop, stalled data, or the operator's own "해제").
  function linkLost(){
    cleanupCharacteristic();stopBleWatchdog();
    if(userDisconnect||!device){
      userDisconnect=false;stopReconnect();releaseWakeLock();
      if(device)device.removeEventListener('gattserverdisconnected',onDisconnected);
      device=null;deviceHadData=false;save('roulette-microbit-id','');
      if(game.state==='spinning')nextRound();
      showWarning('마이크로비트 연결을 해제했어요.');
      connectionUi();setHeadline(game.state);return;
    }
    if(game.state==='spinning'){
      nextRound();showWarning('흔드는 중 무선 연결이 끊겨 이번 회차는 지급하지 않고 취소했어요. 자동으로 다시 연결하는 중이에요…');
    }else{
      showWarning('마이크로비트 연결이 끊겨 자동으로 다시 연결하는 중이에요…');
    }
    startReconnect(RECONNECT_BUDGET_MS);
    connectionUi();setHeadline(game.state);
  }
  function onDisconnected(event){
    if(event?.target && device && event.target!==device)return;
    // Our own retries open and close the link while no stream is up: not a new drop.
    if(isConnecting||(reconnecting&&!characteristic))return;
    linkLost();
  }
  // The micro:bit stopped sending data although Chrome still reports a link: rebuild it.
  function restartStalledLink(){
    const dev=device;
    linkLost();
    try{if(dev?.gatt?.connected)dev.gatt.disconnect();}catch(_){}
  }
  function disconnectByUser(){
    const dev=device;userDisconnect=true;
    linkLost();
    try{if(dev?.gatt?.connected)dev.gatt.disconnect();}catch(_){}
  }
  async function connectBluetooth(){
    if(isConnecting)return;
    audio.unlock();
    if(reconnecting){
      // Operator chose to pick a micro:bit again instead of waiting for the automatic reconnect.
      stopReconnect();
    }else if(device && device.gatt && device.gatt.connected && characteristic){
      // Explicit disconnect: do not leave the former device listening in the background.
      disconnectByUser();
      return;
    }
    if(!bluetoothAvailable){showWarning('블루투스 연결은 HTTPS의 Chrome/Edge에서 지원됩니다. 안드로이드 Chrome 또는 블루투스 지원 PC의 Chrome/Edge에서 열어 주세요. iPhone Safari는 지원하지 않습니다.');return;}
    isConnecting=true;showWarning('여러 대를 쓸 때: 마이크로비트 A 버튼을 누르면 나오는 이름과 같은 "BBC micro:bit [이름]"을 고르세요.');connectionUi();
    const previous=device;
    let picked=null;
    try{
      picked=await navigator.bluetooth.requestDevice({
        // Do not filter by advertised device name: mobile OS and firmware vary.
        // The chosen device must still expose the official micro:bit accelerometer service.
        acceptAllDevices:true,
        optionalServices:[SERVICE]
      });
      // Old chooser attempts must not retain event subscriptions or a half-open link.
      cleanupCharacteristic();stopBleWatchdog();
      if(previous&&previous!==picked){
        previous.removeEventListener('gattserverdisconnected',onDisconnected);
        try{if(previous.gatt.connected)previous.gatt.disconnect();}catch(_){}
      }
      device=picked;deviceHadData=false;userDisconnect=false;linkGen++;
      device.removeEventListener('gattserverdisconnected',onDisconnected);
      // Whalebook/ChromeOS often fails the first GATT connect with "Unknown error";
      // retry before giving up. The disconnect listener is attached only after success.
      const data=await withTimeout(openLink(device,false),LINK_TIMEOUT_MS);
      showWarning('');
      finishLink(device,data);
      nextRound();
    }catch(error){
      cleanupCharacteristic();stopBleWatchdog();
      if(picked?.gatt?.connected)picked.gatt.disconnect();
      if(picked&&picked===device){device=null;releaseWakeLock();}
      if(!picked&&error?.name==='NotFoundError'){
        showWarning('');
        // Chooser closed without a pick: go back to waiting for the micro:bit we already had.
        if(device&&!connected())setTimeout(()=>startReconnect(RECONNECT_BUDGET_MS),0);
      }
      if(error && (picked || error.name!=='NotFoundError')){
        const detail=(error.message||String(error)).slice(0,180);
        showWarning(error.name==='NotFoundError'
          ?'연결 실패: 이 마이크로비트에 Bluetooth 가속도 서비스가 없습니다. 운영 패널의 "전용 HEX 받기" 파일을 마이크로비트에 넣어 주세요.\n'+detail
          :'연결 실패: 마이크로비트 펌웨어가 "페어링 필요(MakeCode 기본값)"로 만들어지면 웨일북이 연결을 거부합니다. 운영 패널의 "전용 HEX 받기" 파일(페어링 불필요)을 USB로 MICROBIT 드라이브에 복사한 뒤, 웨일북 설정 > 블루투스에 BBC micro:bit 항목이 있으면 삭제하고 다시 연결하세요.\n'+detail);
      }
    }finally{isConnecting=false;connectionUi();setHeadline(game.state);}
  }
  // After a page reload, reach the micro:bit this Whalebook used last without the chooser,
  // where the browser allows it (navigator.bluetooth.getDevices).
  async function restoreLastMicrobit(){
    const id=load('roulette-microbit-id','');
    if(!id||!bluetoothAvailable||typeof navigator.bluetooth.getDevices!=='function')return;
    try{
      const known=await navigator.bluetooth.getDevices();
      const dev=known.find(d=>d.id===id);
      if(!dev||device||isConnecting)return;
      device=dev;
      showWarning('지난번에 쓰던 마이크로비트에 다시 연결하는 중이에요…');
      startReconnect(RESTORE_BUDGET_MS);
    }catch(_){}
  }
  function onBleData(event){
    const view=event.target && event.target.value;
    if(!view||view.byteLength<6)return;
    // Official micro:bit BLE accelerometer payload: x/y/z signed int16 little-endian millig.
    const x=view.getInt16(0,true)/1000,y=view.getInt16(2,true)/1000,z=view.getInt16(4,true)/1000;
    if(![x,y,z].every(Number.isFinite)||Math.max(Math.abs(x),Math.abs(y),Math.abs(z))>32)return;
    blePackets++;bleLastPacketAt=performance.now();deviceHadData=true;
    if(blePackets===1||blePackets%10===0){
      $('bleDiagnostics').textContent=`가속도 실측 ${blePackets}개 · ${bleRate}회/초 | X ${x.toFixed(2)}g · Y ${y.toFixed(2)}g · Z ${z.toFixed(2)}g`;
    }
    if(blePackets===1){$('bleLive').textContent='✓ 센서 데이터 수신 확인';if(!/다시 연결됐어요/.test($('warning').textContent))showWarning('');}
    if(!isTesting)onSample(x,y,z,bleLastPacketAt);
  }
  async function testShake(){
    if(!roundSlots.length){showWarning('상품이 모두 소진되어 테스트를 진행할 수 없어요.');return;}
    if(game.state==='spinning'||game.state==='decelerating'||game.state==='choosing'||isTesting||pendingReveal||drawInFlight)return;
    if(game.state==='result')nextRound();
    showWarning('');isTesting=true;demoRound=true;$('testBtn').disabled=true;
    // Browser demo must not start before the first sound effects have decoded.
    await audio.unlock();if(audio.loading)await audio.loading;
    if(!isTesting||!demoRound)return;
    const started=performance.now();
    testTimer=setInterval(()=>{
      const now=performance.now(),t=(now-started)/1000;
      if(t>3.5){clearTest();return;}
      if(t>2.2){onSample(0,0,1,now);return;}
      const beat=Math.sin(t*TAU*4.4),amp=1.25+Math.sin(t*2.4)*.32;
      onSample(beat*amp,Math.cos(t*TAU*4.4)*.72,1+Math.sin(t*TAU*8.8)*.43,now);
    },40);
  }
  function editorRow(row){
    const div=document.createElement('div');div.className='editor-row';div.dataset.id=row.id;
    // baseIssued = what the shared server said when the editor opened; draws made by other
    // roulettes while editing are added on top when saving.
    if(Number.isInteger(row.baseIssued))div.dataset.base=String(row.baseIssued);
    const name=document.createElement('input');name.type='text';name.className='entry-name';name.maxLength=48;name.value=row.name;name.placeholder='상품명';name.setAttribute('aria-label','상품명');
    const grade=document.createElement('select');grade.className='entry-grade';grade.setAttribute('aria-label','보상 등급');
    for(let g=1;g<=5;g++){const opt=document.createElement('option');opt.value=String(g);opt.textContent=GRADE_LABELS[g];grade.append(opt);}grade.value=String(row.grade||5);
    const limit=document.createElement('input');limit.type='number';limit.className='entry-limit';limit.inputMode='numeric';limit.min='0';limit.max=String(Stock.MAX_STOCK);limit.step='1';limit.placeholder='무제한';limit.value=row.limit===null?'':String(row.limit);limit.setAttribute('aria-label','총 지급 가능 수량, 비우면 무제한');
    const perBlock=document.createElement('input');perBlock.type='number';perBlock.className='entry-per-block';perBlock.inputMode='numeric';perBlock.min='0';perBlock.max=String(Stock.MAX_BLOCK);perBlock.step='1';perBlock.placeholder='자동';perBlock.value=row.perBlock===null||row.perBlock===undefined?'':String(row.perBlock);perBlock.setAttribute('aria-label','한 묶음에 나갈 개수, 비우면 남은 재고 비율로 자동');
    const issued=document.createElement('input');issued.type='number';issued.className='entry-issued';issued.inputMode='numeric';issued.min='0';issued.max=String(Stock.MAX_STOCK);issued.step='1';issued.value=String(row.issued);issued.setAttribute('aria-label','이미 지급한 수량');
    const remove=document.createElement('button');remove.className='remove-row';remove.type='button';remove.textContent='✕';remove.title='상품 삭제';remove.setAttribute('aria-label',row.name+' 삭제');
    remove.addEventListener('click',()=>{
      if($('inventoryEditorRows').children.length===1){$('editorHelp').textContent='최소 1종의 상품은 남겨 주세요.';return;}
      div.remove();$('editorHelp').textContent='상품을 삭제했습니다. 저장 버튼을 눌러 적용하세요.';
    });
    div.append(name,grade,limit,perBlock,issued,remove);return div;
  }
  function openEditor(){
    if(game.state==='spinning'||game.state==='choosing'||pendingReveal||drawInFlight){showWarning('룰렛 회전·결과 공개 중에는 상품을 바꿀 수 없어요.');return;}
    cancelTimers();
    const rows=$('inventoryEditorRows');rows.replaceChildren();
    inventory.forEach(p=>rows.append(editorRow({...p,baseIssued:p.issued})));
    $('drawMode').value=drawMode;
    $('quotaMode').checked=quotaMode;
    $('blockSize').value=String(blockSize);
    $('editorHelp').textContent=Shared.ready()?'등급 1=최상 … 5=최하 · 총 수량 빈칸=무제한 · 저장하면 모든 룰렛에 바로 적용돼요.':'⚠ 공유 서버에 연결되어 있지 않아 지금은 저장할 수 없어요.';
    $('editorHelp').classList.remove('invalid');
    $('editOverlay').hidden=false;
    rows.querySelector('.entry-name')?.focus();
  }
  function closeEditor(){
    $('editOverlay').hidden=true;
    // An editor is reachable only outside a visible win modal. Re-arm after a result.
    if(game.state==='result')nextRound();
  }
  function gatherEditor(){
    return Array.from($('inventoryEditorRows').children).map(row=>({
      id:row.dataset.id,name:row.querySelector('.entry-name').value,grade:row.querySelector('.entry-grade').value,
      limit:row.querySelector('.entry-limit').value,
      perBlock:row.querySelector('.entry-per-block').value,
      issued:row.querySelector('.entry-issued').value,
      baseIssued:row.dataset.base===undefined?undefined:Number(row.dataset.base)
    }));
  }
  async function savePrizes(){
    const button=$('savePrizes');
    try{
      const rows=gatherEditor();
      Stock.normalizeInventory(rows); // validate before sending
      button.disabled=true;$('editorHelp').classList.remove('invalid');$('editorHelp').textContent='공유 서버에 저장 중…';
      await Shared.adminRequest('inventory',{method:'PUT',body:{rows,drawMode:$('drawMode').value,quotaMode:$('quotaMode').checked,blockSize:Number($('blockSize').value),source:`${Shared.cfg.device}에서 수정`},timeoutMs:6000});
      $('editOverlay').hidden=true;nextRound();renderPrizes();resizeCanvas();
      showWarning('✓ 상품·재고를 저장했어요. 모든 룰렛에 적용됩니다.');
    }catch(e){$('editorHelp').textContent=(e.status===0?'서버에 연결할 수 없어 저장하지 못했어요. ':'')+e.message;$('editorHelp').classList.add('invalid');}
    finally{button.disabled=false;}
  }
  $('presentBtn').addEventListener('click',()=>setOperator(presentation));
  $('operatorBackdrop').addEventListener('click',()=>setOperator(false));
  $('connectBtn').addEventListener('click',connectBluetooth);
  $('testBtn').addEventListener('click',testShake);
  $('nextBtn').addEventListener('click',nextRound);
  $('overlayNext').addEventListener('click',nextRound);
  $('fullBtn').addEventListener('click',async()=>{
    try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}
    catch(_){showWarning('전체 화면 기능을 사용할 수 없습니다.');}
  });
  $('autoNext').addEventListener('change',e=>{autoNext=e.target.checked;save('capsule-auto',autoNext);});
  $('spinDuration').addEventListener('change',e=>{
    if(game.state==='spinning'||game.state==='decelerating'||game.state==='choosing'||pendingReveal||isTesting){
      e.target.value=String(spinDurationSec);
      showWarning('진행 중에는 시간을 바꿀 수 없습니다. 이번 회차가 끝난 뒤 설정해 주세요.');
      return;
    }
    spinDurationSec=readDuration(e.target.value);
    e.target.value=String(spinDurationSec);
    game.maxShakeMs=spinDurationSec*1000;
    save('capsule-spin-duration',spinDurationSec);
    refreshDurationHelp();
    showWarning('');
  });
  $('soundToggle').addEventListener('change',e=>{soundOn=e.target.checked;save('capsule-sound',soundOn);if(soundOn)audio.unlock();else{soundTestToken++;audio.stopAll();$('soundDiagnostic').textContent='🔇 음소거 중';}});
  $('volumeSlider').addEventListener('input',e=>{volume=+e.target.value;$('volumeValue').textContent=volume+'%';audio.setVolume(volume);save('capsule-volume',volume);});
  $('soundTest').addEventListener('click',async()=>{
    if(!soundOn){showWarning('효과음 체크를 먼저 켜 주세요.');return;}
    if(soundTestBusy||game.state==='spinning'||pendingReveal)return;
    soundTestBusy=true;
    const button=$('soundTest'),token=++soundTestToken;
    button.disabled=true;
    try{
      await audio.unlock();if(audio.loading)await audio.loading;
      if(audio.buffers.size!==SOUND_FILES.length){
        showWarning('효과음 파일에 문제가 있습니다. ZIP의 sounds 폴더 전체를 업로드했는지 확인해 주세요. 누락: '+Array.from(audio.errors).join(', '));
        return;
      }
      showWarning('');
      for(const name of SOUND_FILES){
        if(soundTestToken!==token||game.state==='spinning')break;
        $('soundDiagnostic').textContent=`🔊 효과음 점검 중: ${SOUND_LABELS[name]} (${SOUND_FILES.indexOf(name)+1}/${SOUND_FILES.length})`;
        audio.play(name,name==='shake'||name==='tick'?.55:.8);
        await new Promise(resolve=>setTimeout(resolve,Math.ceil((audio.buffers.get(name)?.duration||.3)*1000)+230));
      }
      if(soundTestToken===token)$('soundDiagnostic').textContent=`✓ 효과음 ${SOUND_FILES.length}종 시연 완료 · 모두 재생됨`;
    }finally{soundTestBusy=false;button.disabled=false;}
  });
  $('editBtn').addEventListener('click',openEditor);$('adminEdit').addEventListener('click',openEditor);
  $('adminForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const input=$('adminCode'),button=$('adminUnlock'),note=$('adminNote'),code=input.value.trim();
    if(!code){input.focus();return;}
    button.disabled=true;note.classList.remove('invalid');note.textContent='확인하는 중…';
    try{await Shared.unlock(code);input.value='';}
    catch(e){note.classList.add('invalid');note.textContent=e.status===401?'관리자 코드가 맞지 않아요.':e.status===0?'서버에 연결할 수 없어요. 인터넷을 확인해 주세요.':e.message;input.select();}
    finally{button.disabled=false;}
  });
  $('adminLock').addEventListener('click',()=>Shared.setKey(''));
  $('adminReset').addEventListener('click',async()=>{
    if(!confirm('행사 재고를 초기화할까요?\n\n· 모든 경품의 지급 수량이 0으로 돌아가요.\n· 모든 룰렛의 당첨 기록이 지워져요.\n· 경품 목록과 총 수량은 기본 명단(보상명단.txt)으로 돌아가요.'))return;
    const button=$('adminReset');button.disabled=true;
    try{await Shared.adminRequest('reset-stock',{method:'POST',body:{},timeoutMs:6000});showWarning('✓ 행사 재고를 초기화했어요. 모든 룰렛에 적용됩니다.');}
    catch(e){showWarning('초기화하지 못했어요: '+e.message);}
    finally{button.disabled=false;}
  });
  $('closeEditor').addEventListener('click',closeEditor);
  $('editOverlay').addEventListener('click',e=>{if(e.target===$('editOverlay'))closeEditor();});
  $('savePrizes').addEventListener('click',savePrizes);
  $('exportPrizes').addEventListener('click',()=>{
    try{
      const payload=JSON.stringify({format:'capsule-roulette-inventory',version:2,grades:'1=best..5=lowest',drawMode,quotaMode,blockSize,exportedAt:new Date().toISOString(),inventory},null,2);
      const url=URL.createObjectURL(new Blob([payload],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='캡슐룰렛_상품재고백업.json';
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      $('editorHelp').classList.remove('invalid');
      $('editorHelp').textContent='상품·재고 백업 파일을 저장했습니다. 다른 기기에서 불러올 수 있어요.';
    }catch(_){$('editorHelp').textContent='백업 파일을 만들지 못했습니다. 브라우저 다운로드 설정을 확인해 주세요.';$('editorHelp').classList.add('invalid');}
  });
  $('importTxt').addEventListener('click',()=>$('importTxtFile').click());
  $('importTxtFile').addEventListener('change',async event=>{
    const file=event.target.files?.[0];event.target.value='';if(!file)return;
    try{
      if(file.size>30000)throw new Error('TXT 파일이 너무 큽니다.');
      const rows=Stock.parseRewardText(await file.text());
      const container=$('inventoryEditorRows');container.replaceChildren();rows.forEach(r=>container.append(editorRow(r)));
      $('editorHelp').classList.remove('invalid');
      $('editorHelp').textContent=`TXT ${rows.length}종을 편집기에 불러왔습니다. 저장 버튼을 누르면 모든 룰렛에 적용돼요.`;
    }catch(err){$('editorHelp').classList.add('invalid');$('editorHelp').textContent='TXT 오류: '+err.message;}
  });
  $('exportTxt').addEventListener('click',()=>{
    try{
      const rows=Stock.normalizeInventory(gatherEditor());
      const text=Stock.toRewardText(rows);
      const uri=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
      const a=document.createElement('a');a.href=uri;a.download='보상명단.txt';document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(uri),10000);
    }catch(err){$('editorHelp').textContent=err.message;}
  });
  $('importPrizes').addEventListener('click',()=>$('importPrizesFile').click());
  $('importPrizesFile').addEventListener('change',async e=>{
    const file=e.target.files?.[0];e.target.value='';if(!file)return;
    try{
      if(file.size>100000)throw new Error('백업 파일이 너무 큽니다.');
      const backup=JSON.parse(await file.text());
      if(backup?.format!=='capsule-roulette-inventory'||![1,2].includes(backup.version))throw new Error('캡슐 룰렛에서 만든 상품·재고 백업 JSON만 불러올 수 있습니다.');
      // Version 1 files used 1=lowest … 4=best; turn them into 1=best … 5=lowest.
      const rows=backup.version===1?(backup.inventory||[]).map(r=>({...r,grade:6-(Number(r.grade)||1)})):backup.inventory;
      const imported=Stock.normalizeInventory(rows);
      if(!confirm(`상품 ${imported.length}종과 지급 수량을 불러올까요? 모든 룰렛의 상품·재고·당첨 기록을 교체합니다.`))return;
      cancelTimers();bonusQueued=false;bonusRound=false;
      await Shared.adminRequest('replace',{method:'POST',body:{inventory:imported,drawMode:backup.drawMode,quotaMode:typeof backup.quotaMode==='boolean'?backup.quotaMode:undefined,blockSize:Number.isInteger(backup.blockSize)?backup.blockSize:undefined,source:'백업 불러오기'},timeoutMs:6000});
      const container=$('inventoryEditorRows');container.replaceChildren();inventory.forEach(row=>container.append(editorRow({...row,baseIssued:row.issued})));
      $('editorHelp').classList.remove('invalid');$('editorHelp').textContent=`✓ 상품 ${inventory.length}종 불러오기 완료 · 지급 수량 포함 · 모든 룰렛에 적용됨`;
      nextRound();renderHistory();renderPrizes();resizeCanvas();
    }catch(error){$('editorHelp').classList.add('invalid');$('editorHelp').textContent='불러오기 실패: '+(error.message||'파일을 확인해 주세요.');}
  });
  $('addPrize').addEventListener('click',()=>{
    const rows=$('inventoryEditorRows');
    if(rows.children.length>=16){$('editorHelp').textContent='상품은 최대 16종입니다.';return;}
    rows.append(editorRow({id:Stock.makeId(),name:'새 상품',grade:1,limit:null,issued:0,perBlock:null}));
    rows.lastElementChild.querySelector('.entry-name').focus();
  });
  $('resetIssued').addEventListener('click',()=>{
    if(confirm('전체 상품의 지급 완료 수량을 0으로 초기화할까요? (저장 전까지 실제 재고는 그대로입니다.)')){
      $('inventoryEditorRows').querySelectorAll('.entry-issued').forEach(input=>input.value='0');
      $('editorHelp').textContent='지급량을 0으로 바꿨습니다. 저장 버튼을 눌러 적용하세요.';
    }
  });
  $('resetPrizes').addEventListener('click',async()=>{
    if(!confirm('기본 명단(보상명단.txt)을 편집기에 불러올까요? (저장 전까지 실제 재고는 그대로입니다.)'))return;
    let rows;
    try{const r=await fetch('./보상명단.txt',{cache:'no-store'});if(!r.ok)throw new Error();rows=Stock.parseRewardText(await r.text());}
    catch(_){rows=Stock.normalizeInventory(DEFAULT_ROWS.map(r=>({...r,issued:0})));}
    const container=$('inventoryEditorRows');container.replaceChildren();rows.forEach(r=>container.append(editorRow(r)));
    $('editorHelp').textContent='기본 명단을 불러왔습니다. 저장 버튼을 누르면 모든 룰렛에 적용돼요.';
  });
  $('undoLast').addEventListener('click',async()=>{
    const last=myLastRecord();
    if(!last){showWarning('이 기기에서 나온 당첨 기록이 없어요.');return;}
    if(!confirm(`이 기기(${Shared.cfg.device})의 마지막 당첨 '${last.prize}' 지급 1건을 취소하고 재고를 1개 돌려놓을까요?`))return;
    try{
      await Shared.adminRequest('undo',{method:'POST',body:{recordId:last.id}});
      nextRound();showWarning(`'${last.prize}' 지급을 취소하고 재고 1개를 복구했습니다.`);
    }catch(e){showWarning('취소하지 못했어요: '+e.message);}
  });
  $('clearHistory').addEventListener('click',async()=>{
    if(!history.length||!confirm('모든 룰렛의 당첨 기록을 지울까요? 지급 수량(재고)은 그대로예요. 필요하면 먼저 CSV로 받아 두세요.'))return;
    try{await Shared.adminRequest('clear-history',{method:'POST',body:{}});}catch(e){showWarning('기록을 지우지 못했어요: '+e.message);}
  });
  $('exportHistory').addEventListener('click',async()=>{
    try{
      const data=await Shared.adminRequest('history',{timeoutMs:8000});
      const esc=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
      const lines=[['시각','룰렛','상품','등급','최고속도','흔들기','방식'].map(esc).join(',')]
        .concat(data.history.slice().reverse().map(r=>[new Date(r.time).toLocaleString('ko-KR'),r.device,r.prize,r.grade,r.peak,r.shakes,r.manual?'손으로':'흔들기'].map(esc).join(',')));
      const url=URL.createObjectURL(new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download=`당첨기록_${Shared.cfg.room}.csv`;document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),10000);
    }catch(e){showWarning('기록을 받지 못했어요: '+e.message);}
  });
  // Shared-server settings (room code, this roulette's name, optional server address).
  function fillServerForm(){
    $('roomInput').value=Shared.cfg.room;
    $('deviceInput').value=Shared.cfg.device;$('serverInput').value=Shared.cfg.server;
  }
  fillServerForm();
  $('serverSave').addEventListener('click',()=>{
    if(drawInFlight||game.state==='choosing'){showWarning('추첨 결과를 받는 중에는 바꿀 수 없어요.');return;}
    const device=$('deviceInput').value.trim().slice(0,24);
    Shared.updateConfig({room:$('roomInput').value,device:device||Shared.cfg.device,server:$('serverInput').value.trim().replace(/\/+$/,'')});
    fillServerForm();inventory=[];history=[];roundSlots=[];nextRound();renderPrizes();renderHistory();resizeCanvas();
    showWarning('공유 서버 설정을 저장했어요. 다시 연결합니다.');
  });
  $('copyLink').addEventListener('click',async()=>{
    const link=Shared.shareLink();
    try{await navigator.clipboard.writeText(link);showWarning('접속 링크를 복사했어요. 다른 웨일북에서 이 링크를 열기만 하면 같은 재고로 함께 돌아가요.');}
    catch(_){prompt('이 링크를 다른 웨일북에서 여세요:',link);}
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('editOverlay').hidden)closeEditor();else if(!presentation)setOperator(false);}});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && game.state==='spinning'){
      nextRound();showWarning('다른 화면으로 전환되어 회차를 취소했습니다.');
    }
    if(!document.hidden){
      // The screen lock is dropped whenever the page is hidden; take it again.
      if(device)holdWakeLock();
      // Back from sleep or another app: try the micro:bit right away instead of waiting out the pause.
      if(reconnecting&&reconnectTimer!==null)scheduleBleReconnect(200);
    }
  });
  window.addEventListener('resize',resizeCanvas,{passive:true});
  // Stage effects follow the actual on-screen wheel center, including orientation / viewport changes.
  if(window.ResizeObserver){
    const wheelLayoutObserver=new ResizeObserver(()=>requestAnimationFrame(resizeCanvas));
    wheelLayoutObserver.observe(frameEl);
    wheelLayoutObserver.observe($('wheelStage'));
  }
  window.addEventListener('orientationchange',()=>requestAnimationFrame(resizeCanvas),{passive:true});
  document.addEventListener('fullscreenchange',()=>{
    const text=document.fullscreenElement?'전체화면 종료':'전체화면 전환';
    $('fullBtn').setAttribute('aria-label',text);
    $('fullBtn').setAttribute('title',text);
    requestAnimationFrame(resizeCanvas);
  });
  if(!bluetoothAvailable)showWarning('이 브라우저에서는 Web Bluetooth를 사용할 수 없습니다. 실제 기기 연결은 HTTPS 사이트의 Chrome/Edge를 이용해 주세요.');
  renderPrizes();renderHistory();connectionUi();setHeadline('ready');
  Shared.connect();Shared.renderStatus();
  restoreLastMicrobit();
  window.addEventListener('online',()=>Shared.connect());
  requestAnimationFrame(()=>{resizeCanvas();requestAnimationFrame(frame);});
  window.__rouletteDiagnostics=()=>({server:{ready:Shared.ready(),room:Shared.cfg.room,device:Shared.cfg.device,version:serverVersion,drawMode,inFlight:!!drawInFlight},state:game.state,winner:game.resultIndex,pendingReveal,prizes:roundSlots.map(x=>x.name),
    inventory:inventory.map(x=>({...x})),history:history.slice(),demo:demoRound,shakes:game.roundShakes,
    speed:game.velocity,angle:game.angle,manual:game.manual,bonusRound,bonusQueued,connected:connected(),legendary:$('resultOverlay').classList.contains('is-legendary'),legendIntro:$('resultOverlay').classList.contains('legend-intro'),soundLoaded:audio.buffers.size,soundFailures:Array.from(audio.errors),soundTrace:audio.playTrace.slice(),soundContext:audio.ctx?.state||'not-started',peak:game.peakPower,remaining:game.startedAt===null?null:Math.max(0,game.maxShakeMs-(performance.now()-game.startedAt)),countdownText:$('shakeTimer').hidden?null:$('shakeTimer').textContent,maxShakeMs:game.maxShakeMs,durationSec:spinDurationSec,tier:window.RouletteCore.rewardTier(game.peakPower),rewardSource});
})();
