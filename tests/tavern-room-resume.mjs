import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {PeerServer} from 'peer';

const hostOrigin = process.env.MIEMIE_HOST_TAVERN ?? 'http://127.0.0.1:18831';
const guestOrigin = process.env.MIEMIE_GUEST_TAVERN ?? 'http://127.0.0.1:18832';
const mixed = process.env.MIEMIE_TEST_MIXED === '1';
const testMoney = process.env.MIEMIE_TEST_RP_MONEY === '1';
const useLargeBook=process.env.MIEMIE_TEST_LARGE_ROOM==='1';
const totalBookEntries=42+Number(useLargeBook);
const streamFixture = process.env.MIEMIE_TEST_STREAM === '1';
const secretAction = '密室里的试验密令';
const guestSecret = '来宾私下递交的暗号';
const newEngine = process.env.MIEMIE_MACRO_ENGINE !== 'legacy';
assert.notEqual(hostOrigin, guestOrigin, 'Use two disposable Tavern installations');
const metadata = JSON.parse(await readFile('dist/MieMie-Extension-update.json'));
const script = JSON.parse(await readFile('dist/' + metadata.asset.name));
const fixtureCard = 'Room Resume Test Card ' + Date.now();
const fixturePreset = fixtureCard + ' Preset';
const fixtureBooks = ['Lore','Side Lore','Chat Lore'].map(name=>fixtureCard+' '+name);
const sideCard = fixtureCard + ' (other card)';
const cardSecret = 'PRIVATE_CARD_CONTEXT_TEST_ONLY';
const fixturePassword = 'test-room-password';
const android=process.env.MIEMIE_ANDROID_CDP;
const trace=step=>{if(process.env.MIEMIE_TRACE)console.log(step);};
const isolated = process.env.MIEMIE_LEGACY_NATIVE_GUEST !== '1';

async function assertInset(page, parent){
  await page.waitFor({state:'visible'});
  const outer=await parent.boundingBox(),inner=await page.boundingBox();
  for(const axis of ['width','height'])assert.ok(Math.abs(inner[axis]-outer[axis]*.95)<2, axis+' must be 95% of the parent');
  assert.ok(Math.abs(inner.x+inner.width/2-outer.x-outer.width/2)<1,'page is centered within its parent horizontally');
  assert.ok(Math.abs(inner.y+inner.height/2-outer.y-outer.height/2)<1,'page is centered within its parent vertically');
}

let signalServer;
let browser;

try {
  await new Promise(resolve => PeerServer({host: '127.0.0.1', port:android?18964:0, path: '/'}, server => {
    signalServer = server;
    resolve();
  }));
  const network = {host: '127.0.0.1', port: signalServer.address().port, path: '/', secure: false, config: {iceServers: []}};
  if(android)network.config={iceTransportPolicy:'relay',iceServers:[{urls:'turn:127.0.0.1:19892?transport=udp',username:'tt-qa',credential:'loopback-only-test'}]};
  const engine=process.env.MIEMIE_LOBBY_BROWSER;
  browser = await (engine==='webkit'?webkit:chromium).launch(engine==='edge'?{channel:'msedge'}:{});
  const errors = [], modelRequests = [];
  let guestAvatarWrites = 0;
  async function client(origin, isHost) {
    const page = await browser.newPage({viewport: {width: 1100, height: 950}, reducedMotion: 'reduce'});
    page.setDefaultTimeout(15000);
    // The HTTP route below does not cover PeerJS sockets. Even if a native
    // dialog interrupts form entry, this fixture must never use a public peer.
    await page.addInitScript(({host,port})=>{
      const Native=window.WebSocket;
      window.WebSocket=new Proxy(Native,{construct(target,args,newTarget){
        const u=new URL(args[0],location.href);
        if(u.hostname!==host||Number(u.port)!==port){
          console.error('QA websocket target mismatch');
          throw new DOMException('Blocked nonfixture socket','SecurityError');
        }
        return Reflect.construct(target,args,newTarget);
      }});
    },{host:network.host,port:network.port});
    page.on('console',m=>{
      if(m.text()==='QA websocket target mismatch'){
        errors.push('Unexpected signaling destination');
        console.error('QA SIGNAL MISMATCH',isHost?'host':'guest');
      }
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    if (process.env.MIEMIE_NO_POPOVER === '1') {
      await page.addInitScript(() => {
        const matches = Element.prototype.matches;
        Element.prototype.matches = function (selector) {
          if (selector.includes(':popover-open')) throw new DOMException('Unsupported selector', 'SyntaxError');
          return matches.call(this, selector);
        };
        delete HTMLElement.prototype.showPopover;
        delete HTMLElement.prototype.hidePopover;
      });
    }
    const onboardingSelector = 'dialog[open]:has(.onboarding) .popup-button-ok';
    const onboarding = page.locator(onboardingSelector);
    const dismissOnboarding = () => page.evaluate(selector => document.querySelector(selector)?.click(), onboardingSelector);
    await page.addLocatorHandler(onboarding, dismissOnboarding);
    const nativeNotice = page.locator('dialog[open].popup:not(:has(.onboarding)):has(.popup-button-ok)').last();
    // A second native notice can replace the first. Await the specific dialog
    // we acknowledged, not the last() locator which would then point at another.
    let nativeNotices = 0;
    await page.addLocatorHandler(nativeNotice, async () => {
      nativeNotices++;
      await page.evaluate(async () => {
        const dialogs=[...document.querySelectorAll('dialog[open].popup:not(:has(.onboarding)):has(.popup-button-ok)')];
        const current=dialogs.at(-1);
        if(!current?.open)return;
        const closed=new Promise(resolve=>current.addEventListener('close',resolve,{once:true}));
        if(!current.hasAttribute('closing')){
          dialogs.at(-1)?.querySelector('.popup-button-ok')?.click();
        }
        await closed;
      });
    }, {noWaitAfter:true});
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if(!isHost&&url.pathname==='/api/characters/edit-avatar')guestAvatarWrites++;
      if (url.origin === origin && url.pathname === '/api/backends/chat-completions/generate') {
        assert.ok(isHost, 'Guest must never call the model');
        modelRequests.push(route.request().postDataJSON());
        if(isolated&&modelRequests.length===1)
          return route.fulfill({status:524,json:{error:{message:'Custom OpenAI endpoint failed with status 524',code:524}}});
        const content='共同剧情测试。<user0><status>房主专属'+(testMoney?'\n💰持有金钱: 2000':'')+
          '</status></user0><user1><status>来宾专属'+(testMoney?'\n💰持有金钱: 1650':'')+'</status></user1>';
        if(modelRequests.at(-1).stream){
          const chunks=[content.slice(0,20),content.slice(20)].map((text,index)=>
            ({choices:[{index:0,delta:{content:text},finish_reason:index===1?'stop':null}]}));
          return route.fulfill({contentType:'text/event-stream',
            body:chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n'});
        }
        return route.fulfill({json:{choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}});
      }
      if (url.pathname.endsWith('/log.js') && url.hostname.endsWith('jsdelivr.net')) return route.fulfill({body: ''});
      if (url.origin === origin || url.origin === 'http://127.0.0.1:' + network.port || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
      return route.abort();
    });
    await page.goto(origin);
    async function ready() {
      await page.waitForFunction(() => window.SillyTavern && window.TavernHelper, null, {timeout: 60000});
      await dismissOnboarding();
      await page.waitForFunction(() => !!SillyTavern.getContext().powerUserSettings?.personas);
      // Context and extension globals appear before the native character list
      // has finished loading. Only seed a test player after the native UI is ready.
      await page.waitForFunction(() => {
        const {eventSource,eventTypes}=SillyTavern.getContext();
        return eventSource.autoFireLastArgs?.has(eventTypes.APP_READY);
      },null,{timeout:60000});
    }
    await ready();trace('Loaded '+origin);
    await page.evaluate(async ({isHost, fixtureCard, fixturePreset, fixtureBooks, sideCard, cardSecret, newEngine, testMoney, largeRoom}) => {
      const st = await import('/script.js');
      const c = SillyTavern.getContext();
      if(isHost&&Array.isArray(c.extensionSettings.regex))c.extensionSettings.regex=c.extensionSettings.regex.filter(r=>!['本房间显示更新','成员显示冲突'].includes(r.scriptName));
      const name = isHost ? '房主测试身份' : '来宾测试身份';
      const personaId = 'miemie-test-persona.png';
      const profile = '联机测试人员';
      Object.assign(c.powerUserSettings, {persona_description: profile, experimental_macro_engine: newEngine});
      c.powerUserSettings.personas[personaId] = name;
      c.powerUserSettings.persona_descriptions[personaId] = {description: profile};
      const createCard = async card => {
        const result = await fetch('/api/characters/create', {method: 'POST', headers: {'X-CSRF-Token': c.getRequestHeaders()['X-CSRF-Token']}, body: card});
        if (!result.ok) throw Error('Failed to create the test card');
        await st.getCharacters();
      };
      if (!isHost) {
        {
          const name='虚拟金钱测试来宾的本地聊天';
          if(!c.characters.some(card=>card.name===name)){
            const card=new FormData();
            card.set('ch_name',name);
            card.set('first_mes','本地测试对话。');
            await createCard(card);
          }
          await st.selectCharacterById(c.characters.findIndex(card=>card.name===name));
          const target='单人验收 '+Date.now();
          await SillyTavern.getContext().openCharacterChat(target);
          const active=SillyTavern.getContext();
          if(active.getCurrentChatId()!==target || active.chat[0]?.mes!=='本地测试对话。'){
            throw Error('Guest test chat changed during setup. No extra save attempted.');
          }
          await active.saveChat();
        }
        return;
      }
      if (!c.characters.some(card => card.name === sideCard)) {
        const card = new FormData();
        card.set('ch_name', sideCard);
        card.set('first_mes', '另一张角色卡的开场');
        await createCard(card);
      }
      if (!c.characters.some(card => card.name === fixtureCard)) {
        const card = new FormData();
        card.set('ch_name', fixtureCard);
        card.set('first_mes', '开场正文 FIXTURE_NEVER_MATCH FIXTURE_PRESET_NEVER_MATCH');
        card.set('description', cardSecret);
        card.set('creator_notes', '地图资源分片测试。'.repeat(7000));
        await createCard(card);
      }
      const index = SillyTavern.getContext().characters.findIndex(card => card.name === fixtureCard);
      await st.selectCharacterById(index);
      document.querySelector('#main_api').value = 'openai';
      document.querySelector('#main_api').dispatchEvent(new Event('change', {bubbles: true}));
      st.setOnlineStatus('Valid');
      const oai = await import('/scripts/openai.js');
      Object.assign(oai.oai_settings, {chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18795/v1', custom_model: 'fixture', stream_openai: false});
      const books=fixtureBooks;
      for(const [index,book] of books.entries()){
        if(!TavernHelper.getWorldbookNames().includes(book))await TavernHelper.createWorldbook(book,[]);
        await TavernHelper.replaceWorldbook(book,[]);
        await TavernHelper.createWorldbookEntries(book,[{
          name:'地图秘密',enabled:true,strategy:{type:'constant',keys:[]},content:'LOBBY_IMPORTED_WORLD_ENTRY_'+index,
        }]);
        if(index===0)await TavernHelper.createWorldbookEntries(book,[{
          name:'站台档案',enabled:true,strategy:{type:'selective',keys:['银色车票'],keys_secondary:{logic:'and_all',keys:['旧站台','夜班']}},
          content:'车站在午夜停运。\n\n<em>这一行是世界书原文。</em>',
        },...Array.from({length:40},(_,index)=>({
          name:'旧档案 '+(index+1),enabled:false,strategy:{type:'selective',keys:[`停用关键词${index+1}`]},content:'未启用的旧档案。',
        }))]);
        if(largeRoom&&index===0){
          const data=new Uint8Array(48*1024),blocks=[];
          for(let i=0;i<272;i++){crypto.getRandomValues(data);blocks.push(btoa(String.fromCharCode(...data)));}
          await TavernHelper.createWorldbookEntries(book,[{name:'大型资源回归',enabled:false,content:blocks.join('')}]);
        }
        const source=await c.loadWorldInfo(book);
        if(index===0)for(const entry of Object.values(source.entries)){
          if(entry.comment==='站台档案')entry.order=200;
          if(entry.comment==='旧档案 2')entry.order=300;
        }
        await c.saveWorldInfo(book,source,true);
      }
      await TavernHelper.rebindCharWorldbooks('current',{primary:books[0],additional:[books[1]]});
      await TavernHelper.rebindChatWorldbook('current',books[2]);
      await TavernHelper.rebindGlobalWorldbooks([...new Set([...TavernHelper.getGlobalWorldbookNames(),books[1]])]);
      const scripts=TavernHelper.getScriptTrees({type:'character'});
      if(!scripts.some(script=>script.name==='同步测试脚本')){
        TavernHelper.replaceScriptTrees([...scripts,{name:'同步测试脚本',type:'script',enabled:true,
          content:'window.parent.__miemieFixtureCardScript=true;',data:{fixture:'FIXTURE_HOST_CARD_RUNTIME'},export_with:{data:true}},
          {name:'隔离显示脚本',type:'script',enabled:true,content:'// @miemie-room-display 1\nif(typeof registerRoomDisplay==="function")registerRoomDisplay(text=>text.replace("第三个开场","第三个开场（房间显示）"));'}],{type:'character'});
      }
      await TavernHelper.replaceTavernRegexes([{
        id:crypto.randomUUID(),script_name:'同步测试正则',enabled:true,find_regex:'FIXTURE_NEVER_MATCH',
        replace_string:'FIXTURE_CARD_RENDERED',trim_strings:[],source:{ai_output:true},destination:{display:true,prompt:false},
        run_on_edit:false,min_depth:null,max_depth:null,
      }],{type:'character'});
      const preset=TavernHelper.getPreset('in_use');
      preset.extensions.regex_scripts=[{
        id:crypto.randomUUID(),script_name:'预设状态栏正则',enabled:true,find_regex:'FIXTURE_PRESET_NEVER_MATCH',
        replace_string:'FIXTURE_PRESET_RENDERED',trim_strings:[],source:{ai_output:true},destination:{display:true,prompt:false},
        run_on_edit:false,min_depth:null,max_depth:null,
      }];
      delete preset.extensions.tavern_helper;
      await TavernHelper.createPreset(fixturePreset,preset);
      TavernHelper.loadPreset(fixturePreset);
      if(isHost){
        const engine=await import('/scripts/extensions/regex/engine.js');
        engine.allowScopedScripts?.(SillyTavern.getContext().characters[index].avatar);
        engine.allowPresetScripts?.(engine.getCurrentPresetAPI(),fixturePreset);
      }
    }, {isHost, fixtureCard, fixturePreset, fixtureBooks, sideCard, cardSecret, newEngine, testMoney, largeRoom:useLargeBook});
    trace('Prepared fixture '+origin);
    const replaced=await page.evaluate(artifact=>{
      window.__lobbyBeforeAcceptanceInstall=window.__miemieMultiplayerLobbyV1;
      const existing=TavernHelper.getScriptTrees({type:'global'});
      const old=existing.find(row=>row.id===artifact.id||row.name===artifact.name);
      if(old?.content===artifact.content && existing.filter(row=>row.id===artifact.id||row.name.startsWith('咩咩联机大厅 ')).length===1)return false;
      const trees=[...existing.filter(row=>row.id!==artifact.id&&!row.name.startsWith('咩咩联机大厅 ')),artifact];
      TavernHelper.replaceScriptTrees(trees,{type:'global'});
      return true;
    },script);
    try{await page.waitForFunction(replaced=>!!window.__miemieMultiplayerLobbyV1
      &&(!replaced||window.__miemieMultiplayerLobbyV1!==window.__lobbyBeforeAcceptanceInstall),replaced);}
    catch(error){throw Error('测试酒馆启动扩展失败：'+errors.join('；'),{cause:error});}
    const main = page.locator('.mm-main');
    async function open() {
      await page.evaluate(() => window.__miemieMultiplayerLobbyV1.open());
      await main.locator('[data-act="settings"]').waitFor({state:'visible'});
    }
    async function reload() {
      await page.reload();
      await ready();
      await page.waitForFunction(() => window.__miemieMultiplayerLobbyV1);
      assert.equal(await main.isHidden(), true);
      await open();
    }
    await open();trace('Opened '+origin);
    await main.locator('.mm-persona-picker summary').click();
    await main.locator('[data-act="select-persona:miemie-test-persona.png"]').click();
    const networkPanel = main.locator('[data-detail="network"]');
    const beforeOpen = nativeNotices;
    await networkPanel.locator('summary').click();
    // A native modal can take focus between pointerdown and click. Run any
    // pending notice handler first and only repeat that interrupted disclosure.
    await networkPanel.locator('summary').click({trial:true});
    if(!await networkPanel.evaluate(panel=>panel.open) && nativeNotices!==beforeOpen){
      console.log('Native notice interrupted the advanced settings disclosure');
      await networkPanel.locator('summary').click();
    }
    await main.locator('[data-field="network"]').fill(JSON.stringify(network));
    assert.ok(await main.locator('[data-field="network"]').inputValue()===JSON.stringify(network),'Local network configuration was not entered');
    await main.locator('[data-detail="network"] summary').click();
    return {page, main, open, reload, click: action => main.locator('[data-act="' + action + '"]').click()};
  }

  const host = await client(hostOrigin, true);
  const guest = await client(guestOrigin, false);
    if(process.env.MIEMIE_TWINTAIL_FIXTURE){
      const twin=JSON.parse(await readFile(process.env.MIEMIE_TWINTAIL_FIXTURE));
      for(const player of [host,guest]){
        await player.page.evaluate(async t=>{const a=TavernHelper.getScriptTrees({type:'global'});
          await TavernHelper.replaceScriptTrees([...a.filter(x=>x.id!==t.id),{...t,enabled:true}],{type:'global'});},twin);
        await player.page.waitForFunction(()=>!!window.__twintailPlugin__);trace('Double ponytail ready');
      }
    }
  assert.equal(await guest.page.evaluate(name => SillyTavern.getContext().characters.some(c => c.name === name), fixtureCard), false);
  if(isolated)await host.page.evaluate(async()=>{
    const c=SillyTavern.getContext(),first=c.chat[0];
    const selected='第三个开场 FIXTURE_NEVER_MATCH FIXTURE_PRESET_NEVER_MATCH';
    first.swipes=[first.mes,'第二个开场',selected];first.swipe_id=2;first.mes=selected;
    await c.saveChat();
  });
  const originalChat = await host.page.evaluate(() => SillyTavern.getContext().getCurrentChatId());
  await host.click('entry:create');
  await host.main.locator('[data-field="title"]').fill('夜间列车');
  await host.main.locator('[data-field="password"]').fill(fixturePassword);
  await host.main.locator('[data-field="intro"]').fill('公开简介 <img src="/private-card-test">\n轮流搜查车厢\n灯光忽明忽暗');
  assert.equal(await host.main.locator('[data-field="rules"],[data-field="opening"]').count(),0);
  await host.click('host');trace('Room created');
  await host.click('open:visibility');
  await host.click(mixed?'mode:mixed':'mode:hidden');
  await host.main.getByRole('button',{name:'确认',exact:true}).click();
  assert.equal(await host.main.locator('[data-act="toggle-action-encoding"]').count(),0);
  assert.equal(await host.main.locator('[data-host-opening]').count(),0);
  const code = await host.main.locator('.mm-invite').inputValue();
  assert.match(code, /^\d{6}$/);
  await host.page.waitForFunction(()=>document.querySelector('#send_textarea').readOnly);
  async function verifySwipePickerGate(player,locked) {
    const wasOpen=await player.main.isVisible();
    if(wasOpen){
      await player.click('close');
      await player.main.waitFor({state:'hidden'});
    }
    const result=await player.page.locator('#chat > .mes[mesid="0"] .swipes-counter').evaluate(counter=>{
      const control=document.createElement('span');
      counter.append(control);
      const events=[
        new MouseEvent('click',{bubbles:true,cancelable:true}),
        new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}),
        new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}),
        new Event('touchstart',{bubbles:true,cancelable:true}),
        new MouseEvent('contextmenu',{bubbles:true,cancelable:true}),
      ];
      const received=[];
      const listener=event=>{
        if(event.target!==control)return;
        received.push(event.type);
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const types=[...new Set(events.map(event=>event.type))];
      for(const type of types)document.addEventListener(type,listener,true);
      try{
        for(const event of events)control.dispatchEvent(event);
        return received;
      }finally{
        for(const type of types)document.removeEventListener(type,listener,true);
        control.remove();
      }
    });
    assert.deepEqual(result,locked?[]:['click','keydown','keydown','touchstart','contextmenu']);
    if(wasOpen)await player.open();
  }
  async function swipeHost(direction){
    const wasOpen=await host.main.isVisible();
    if(wasOpen)await host.click('close');
    const arrow=host.page.locator('#chat > .mes[mesid="0"] .swipe_'+direction);
    await arrow.click();
    if(wasOpen)await host.open();
  }
  await verifySwipePickerGate(host,false);
  const linkedChat=host.main.getByRole('region',{name:'联机对话'});
  assert.equal(await linkedChat.locator('strong').textContent(),fixtureCard);
  assert.notEqual(await linkedChat.locator('small').textContent(),originalChat);
  assert.equal(await linkedChat.getByRole('status').textContent(),'当前已打开');
  assert.equal(await linkedChat.getByRole('button',{name:'返回联机对话'}).count(),0);
  assert.equal(await linkedChat.getByRole('group',{name:'房间设置'}).getByRole('button').count(),2);
  if(isolated){
    if(android){
      const guestNetwork=structuredClone(network);
      guestNetwork.config.iceServers[0].urls='turn:10.0.2.2:19892?transport=udp';
      await (await import('./android-room-isolation.mjs')).androidGuest(android,script,guestNetwork,code,fixturePassword,host);
    }
    const state=()=>guest.page.evaluate(async()=>{
      const c=SillyTavern.getContext();
      const response=await fetch('/api/characters/all',{method:'POST',headers:c.getRequestHeaders(),body:'{}'});
      if(!response.ok)throw Error('Cannot read the saved fixture characters: '+response.status);
      const cards=(await response.json()).map(row=>row.avatar).sort();
      return {cards,chat:c.getCurrentChatId(),books:TavernHelper.getWorldbookNames(),preset:TavernHelper.getLoadedPresetName(),
        rx:c.extensionSettings.regex,tools:TavernHelper.getScriptTrees({type:'global'}).map(s=>[s.id,s.enabled])};
    });
    const roomCache=()=>guest.page.evaluate(()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('miemie-multiplayer-lobby-maps',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('maps');
      request.onsuccess=()=>{const db=request.result,query=db.transaction('maps').objectStore('maps').getAllKeys();
        query.onsuccess=()=>{resolve(query.result.filter(k=>String(k).startsWith('isolated:')));db.close();};query.onerror=()=>reject(query.error);};
      request.onerror=()=>reject(request.error);
    }));
    await guest.page.evaluate(()=>{
      const c=SillyTavern.getContext();
      c.extensionSettings.regex??=[];
      c.extensionSettings.regex.push({id:crypto.randomUUID(),scriptName:'成员显示冲突',placement:[2],disabled:false,
        findRegex:'/共同剧情测试/g',replaceString:'成员本地规则误入联机',markdownOnly:true,trimStrings:[]});
      c.saveSettingsDebounced();
    });
    const carrier=await guest.page.evaluate(()=>{const c=SillyTavern.getContext();return c.characters[c.characterId].avatar;});
    const before=await state(),oldCache=await roomCache();trace('Checked original data');
    await guest.main.locator('[data-field="invite"]').fill(code);
    await guest.main.locator('[data-field="password"]').fill(fixturePassword);
    await guest.click('join');
    const approval=guest.main.locator('[data-act="map-confirm"]');
    const failed=guest.main.locator('[data-act="map-retry"]');
    const installed=guest.main.getByRole('button',{name:'房间资源',exact:true});
    await installed.or(approval).or(failed).first().waitFor({timeout:process.env.MIEMIE_TEST_LARGE_ROOM==='1'?180000:30000});
    assert.equal(await approval.count(),0,'Isolated resources require no second click');
    assert.ok(await installed.isVisible(),await guest.main.innerText());
    await guest.click('close');
    const story=guest.page.locator('#chat');
    await story.getByText(/第三个开场（房间显示）.*FIXTURE_CARD_RENDERED.*FIXTURE_PRESET_RENDERED/).waitFor();
    const firstRoomCard=await guest.page.evaluate(()=>{const c=SillyTavern.getContext(),card=c.characters[c.characterId];
      if(!c.chatMetadata.miemie_room_id||card.data.extensions.miemie_guest_room.id!==c.chatMetadata.miemie_room_id)throw Error('missing dedicated room card');
      if(card.description||card.data.extensions.world||card.data.extensions.tavern_helper)throw Error('room content leaked');
      return card.avatar;
    });
    assert.notEqual(firstRoomCard,carrier);
    const stored={...before,cards:[...before.cards,firstRoomCard].sort()};
    assert.deepEqual({...await state(),chat:before.chat},stored);
    assert.equal(await guest.page.evaluate(()=>!!window.__miemieFixtureCardScript),false);
    await verifySwipePickerGate(guest,true);
    await swipeHost('left');
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat[0]?.mes==='第二个开场');
    await swipeHost('right');
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat[0]?.mes.startsWith('第三个开场'));
    const cached=await roomCache();assert.equal(cached.length,oldCache.length+1);
    await host.page.evaluate(()=>{
      const c=SillyTavern.getContext(),rules=c.extensionSettings.regex??=[];
      rules.push({id:crypto.randomUUID(),scriptName:'本房间显示更新',disabled:false,placement:[2],
        findRegex:'/FIXTURE_PRESET_NEVER_MATCH/g',replaceString:'FIXTURE_PRESET_UPDATED',trimStrings:[],markdownOnly:true});
    });
    await guest.open();
    await story.getByText(/第三个开场（房间显示）.*FIXTURE_CARD_RENDERED.*FIXTURE_PRESET_UPDATED/).waitFor();
    if(await guest.main.isVisible())await guest.click('close');
    await guest.page.evaluate(async ({carrier,chat})=>{
      const c=SillyTavern.getContext();
      await c.selectCharacterById(c.characters.findIndex(ch=>ch.avatar===carrier));
      if(SillyTavern.getContext().getCurrentChatId()!==chat)await c.openCharacterChat(chat);
    },{carrier,chat:before.chat});
    await guest.page.waitForFunction(()=>!document.querySelector('#send_textarea').readOnly);
    assert.doesNotMatch(await story.innerText(),/FIXTURE_CARD_RENDERED|第三个开场/);
    await swipeHost('left');
    await guest.page.waitForFunction(()=>new Promise(resolve=>{
      const req=indexedDB.open('miemie-multiplayer-lobby-maps',1);
      req.onsuccess=()=>{const db=req.result,q=db.transaction('maps').objectStore('maps').getAll();
        q.onsuccess=()=>{resolve(q.result.some(x=>x?.map?.opening==='第二个开场'));db.close();};};
    }));
    await guest.open();await guest.click('return-chat');
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat[0]?.mes==='第二个开场');
    await swipeHost('right');
    await story.getByText(/第三个开场（房间显示）.*FIXTURE_CARD_RENDERED.*FIXTURE_PRESET_UPDATED/).waitFor();
    await guest.reload();await guest.click('open:library');
    await guest.main.locator('[data-field="resumePassword"]').fill(fixturePassword);
    await guest.main.locator('[data-act^="resume-room:"]').click();await guest.main.getByText('房间资源',{exact:true}).waitFor({timeout:35000}).catch(async error=>{throw Error('返回房间失败 '+(await guest.main.innerText()).slice(-1500),{cause:error});});
    assert.equal(await guest.main.locator('[data-act="map-confirm"]').count(),0);
    assert.deepEqual(await roomCache(),cached);
    await guest.page.evaluate(()=>{
      const c=SillyTavern.getContext();window.__roomObserverCount=0;
      c.eventSource.on(c.eventTypes.CHARACTER_MESSAGE_RENDERED,()=>{window.__roomObserverCount++;});
    });
    assert.equal(await host.main.getByRole('button',{name:'永久结束本局'}).count(),0);
    assert.equal(await host.main.locator('.mm-room-exit-actions').getByRole('button',{name:'离开房间'}).count(),1);
    const dormantAction=host.page.locator('.mm-inline-action');
    const dormantBounds=await dormantAction.boundingBox();
    await host.page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}}));
    for(const [control,label] of [['copy','房间邀请已复制'],['copy-full','完整邀请已复制（不含密码）']]){
      await host.click(control);
      await host.main.getByText(label,{exact:true}).waitFor();
      const badge=host.main.locator(`[data-act="${control}"] .mm-command-badge`);
      await badge.waitFor();
      assert.match(await badge.innerText(),/已复制/);
      assert.equal(await host.main.locator('.mm-command-badge').count(),1);
      assert.equal(await host.main.locator('.mm-notice').count(),0);
      assert.equal(await dormantAction.locator('.mm-action-feedback').count(),0);
      assert.deepEqual(await dormantAction.boundingBox(),dormantBounds);
    }
    await host.page.emulateMedia({reducedMotion:'no-preference'});
    await host.page.evaluate(()=>{
      const nativeAnimate=Element.prototype.animate;
      const motions=window.__roomSheetMotions=[];
      Element.prototype.animate=function(frames,timing){
        if(this.matches('.mm-room-sheet'))motions.push({frames, duration:timing.duration, easing:timing.easing});
        return nativeAnimate.call(this,frames,timing);
      };
      window.__restoreRoomSheetMotion=()=>{Element.prototype.animate=nativeAnimate;};
    });
    await host.click('open:visibility');
    const visibility=host.main.locator('.mm-room-sheet:visible');
    await visibility.evaluate(node=>Promise.allSettled(node.getAnimations().map(animation=>animation.finished)));
    assert.ok(await visibility.evaluate(el=>el.getBoundingClientRect().width<=490&&el.getBoundingClientRect().height<el.closest('.mm-main').clientHeight*.9));
    await visibility.getByRole('button',{name:'确认',exact:true}).click();
    await visibility.waitFor({state:'hidden'});
    // Exercise the production sync center in both the lobby and archived room.
    await host.main.locator('[data-act="open:scripts"]').last().click();
    const sheet=host.main.locator('.mm-sync-sheet:not(.mm-sync-archive)');
    await sheet.getByRole('heading',{name:'同步中心',exact:true}).waitFor();
    await sheet.evaluate(node=>Promise.allSettled(node.getAnimations().map(animation=>animation.finished)));
    const syncFrame=await sheet.evaluate(node=>[getComputedStyle(node).borderTopWidth,getComputedStyle(node).borderTopColor]);
    assert.equal(syncFrame[0],'1px');
    await sheet.getByRole('button',{name:'返回房间',exact:true}).click();
    await sheet.waitFor({state:'hidden'});
    const motions=await host.page.evaluate(()=>{
      window.__restoreRoomSheetMotion();
      return window.__roomSheetMotions;
    });
    assert.equal(motions.length,4);
    for(const [visibilityMotion,syncMotion] of [[motions[0],motions[2]],[motions[1],motions[3]]]){
      assert.equal(visibilityMotion.duration,syncMotion.duration);
      assert.equal(visibilityMotion.easing,syncMotion.easing);
      assert.ok(syncMotion.frames.some(frame=>frame.transform.startsWith('translate(')&&frame.transform.includes('scale(')));
    }
    await host.page.emulateMedia({reducedMotion:'reduce'});
    await host.click('open:scripts');
    await sheet.getByRole('heading',{name:'同步中心',exact:true}).waitFor();
    await assertInset(sheet,host.main);
    const initialSheet=await sheet.boundingBox();
    const initialFooter=await sheet.locator('footer').boundingBox();
    assert.equal(await sheet.locator('.mm-sync-bar-row').count(),5);
    assert.equal(await sheet.locator('footer button').count(),1);
    assert.equal(await sheet.getByRole('button',{name:'导入到我的酒馆'}).count(),0);
    assert.equal(await sheet.locator('.mm-lobby-dock-shell').evaluate(node=>node.clientWidth-node.querySelector('button').clientWidth),10);
    assert.ok(await host.page.locator('[data-lobby-tool="chat"]').isHidden());
    await sheet.getByRole('button',{name:/预设.*\d/}).click();
    const firstResource=sheet.locator('.mm-sync-item').first();
    const details=sheet.locator('.mm-sync-resource-detail');
    await firstResource.click();
    await details.getByRole('button',{name:'导入到我的酒馆',exact:true}).waitFor();
    await assertInset(details,sheet);
    const initialDetail=await details.boundingBox();
    const back=details.getByRole('button',{name:'返回',exact:true});
    const initialBack=await back.boundingBox();
    assert.deepEqual(await details.locator('footer button').allTextContents(),['返回']);
    assert.equal(await details.locator('header button').count(),0);
    const importButton=details.getByRole('button',{name:'导入到我的酒馆',exact:true});
    const initialImport=await importButton.boundingBox(),catalog=await details.locator('.mm-sync-detail-catalog').boundingBox();
    assert.ok(initialImport.y+initialImport.height<=catalog.y);
    assert.ok(Math.abs(initialImport.x-catalog.x)<1&&Math.abs(initialImport.width-catalog.width)<1);
    assert.equal(await details.locator('.mm-scroll [data-sync-import]').count(),0);
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await host.main.screenshot({path:'test-results/sync-resource-detail.png'});
    const presetReader=details.locator('.mm-sync-detail-file[open] .mm-reader');
    await presetReader.getByRole('heading',{name:'提示词',exact:true}).waitFor();
    assert.equal(await presetReader.locator('.mm-reader-raw pre').textContent(),'');
    await presetReader.locator('.mm-reader-raw>summary').click();
    await presetReader.locator('.mm-reader-raw[open] pre').filter({hasText:'{'}).waitFor();
    assert.deepEqual(await details.boundingBox(),initialDetail);
    assert.deepEqual(await back.boundingBox(),initialBack);
    assert.deepEqual(await importButton.boundingBox(),initialImport);
    await back.click();
    await details.waitFor({state:'hidden'});
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await sheet.screenshot({path:'test-results/sync-center-desktop.png'});
    await host.page.emulateMedia({reducedMotion:'no-preference'});
    await sheet.evaluate(node=>{
      const animate=Element.prototype.animate;
      Element.prototype.animate=function (...args){
        if(this.matches('.mm-sync-content'))node.dataset.syncAnimated='true';
        return animate.apply(this,args);
      };
      window.__restoreSyncMotion=()=>{Element.prototype.animate=animate;};
    });
    await sheet.getByRole('button',{name:/脚本与扩展/}).click();
    await sheet.getByRole('heading',{name:'脚本同步 V2'}).waitFor();
    assert.deepEqual(await sheet.boundingBox(),initialSheet);
    assert.deepEqual(await sheet.locator('footer').boundingBox(),initialFooter);
    assert.equal(await sheet.getAttribute('data-sync-animated'),'true');
    await host.page.emulateMedia({reducedMotion:'reduce'});
    await sheet.evaluate(node=>delete node.dataset.syncAnimated);
    assert.equal(await sheet.getByRole('button',{name:'刷新',exact:true}).isEnabled(),true);
    await sheet.getByRole('button',{name:'刷新',exact:true}).click();
    await sheet.getByRole('button',{name:/资源目录/}).click();
    assert.equal(await sheet.getAttribute('data-sync-animated'),null);
    await host.page.evaluate(()=>window.__restoreSyncMotion());
    assert.equal(await sheet.locator('.mm-sync-nav [aria-pressed="true"] span').innerText(),'预设');
    const desktop=host.page.viewportSize();
    await host.page.setViewportSize({width:390,height:810});
    assert.ok(await sheet.evaluate(node=>[node,...node.querySelectorAll('.mm-sync-content,.mm-sync-inventory')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await sheet.screenshot({path:'test-results/sync-center-mobile.png'});
    await host.page.setViewportSize(desktop);
    await sheet.getByRole('button',{name:/^角色卡/}).click();
    await sheet.getByText(fixtureBooks[0],{exact:true}).click();
    await assertInset(details,sheet);
    const book=details.locator('.mm-sync-detail-file[open]');
    assert.equal(await book.count(),1);
    await book.getByText(totalBookEntries+' 条',{exact:true}).waitFor();
    const worldSearch=book.getByRole('searchbox');
    const more=book.getByRole('button',{name:'显示更多条目'});
    assert.equal(await book.locator('.mm-reader-entry').count(),40);
    const entryTitles=book.locator('.mm-reader-entry-name strong');
    assert.deepEqual((await entryTitles.allTextContents()).slice(0,4),['旧档案 2','站台档案','地图秘密','旧档案 1']);
    await more.click();
    await book.getByText('旧档案 40',{exact:true}).waitFor();
    assert.equal(await book.locator('.mm-reader-entry').count(),totalBookEntries);
    if(useLargeBook)await book.getByText('大型资源回归',{exact:true}).waitFor();
    assert.equal(await more.isVisible(),false);
    await worldSearch.fill('停用关键词40');
    await book.getByText('1 / '+totalBookEntries+' 条',{exact:true}).waitFor();
    await book.locator('.mm-reader-entry>summary').press('Enter');
    await book.getByText('未启用的旧档案。',{exact:true}).waitFor();
    assert.equal(await book.getByText('已停用',{exact:true}).count(),1);
    await worldSearch.fill('没有这个条目');
    await book.getByText('没有匹配的条目。',{exact:true}).waitFor();
    await worldSearch.fill('档案');
    assert.deepEqual((await entryTitles.allTextContents()).slice(0,3),['旧档案 2','站台档案','旧档案 1']);
    await worldSearch.fill('旧站台');
    const previewFrame=await details.boundingBox(),previewBack=await back.boundingBox();
    await book.getByText('站台档案',{exact:true}).click();
    await book.getByText('命中全部副关键词',{exact:true}).waitFor();
    await book.getByText('银色车票',{exact:true}).waitFor();
    await book.getByText('插入位置',{exact:true}).waitFor();
    const prose=book.locator('.mm-reader-copy');
    assert.equal(await prose.textContent(),'车站在午夜停运。\n\n<em>这一行是世界书原文。</em>');
    assert.equal(await prose.locator('em').count(),0);
    assert.deepEqual(await details.boundingBox(),previewFrame);
    assert.deepEqual(await back.boundingBox(),previewBack);
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await details.screenshot({path:'test-results/worldbook-reader-desktop.png'});
    await host.page.setViewportSize({width:390,height:810});
    assert.ok(await details.evaluate(node=>[node,...node.querySelectorAll('.mm-sync-detail-body,.mm-reader,.mm-reader-copy')]
      .every(el=>el.scrollWidth<=el.clientWidth+1)));
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await details.screenshot({path:'test-results/worldbook-reader-mobile.png'});
    await back.click();
    await details.waitFor({state:'hidden'});
    await host.page.setViewportSize(desktop);
    await sheet.getByRole('button',{name:'返回房间',exact:true}).click();
    await sheet.waitFor({state:'hidden'});
    await host.page.locator('[data-lobby-tool="chat"]').waitFor({state:'visible'});
    await guest.click('ready');await host.click('start');
    for(const player of [host,guest]){
      try{await player.page.getByRole('button',{name:'踏入故事'}).click();}
      catch(e){throw Error((player===host?'房主':'成员')+'未显示仪式：'+await host.main.innerText()+'；'+await guest.main.innerText(),{cause:e});}
    }
    await host.page.evaluate(()=>{
      const c=SillyTavern.getContext();
      window.fixtureNativeRound={starts:0,received:[]};
      c.eventSource.on(c.eventTypes.GENERATION_STARTED,(type,_options,dry)=>{
        if(type==='normal'&&!dry)window.fixtureNativeRound.starts++;
      });
      c.eventSource.on(c.eventTypes.MESSAGE_RECEIVED,(index,type)=>{
        window.fixtureNativeRound.received.push({index,type,text:c.chat[index]?.mes??''});
      });
    });
    await host.page.evaluate(stream=>{
      const toggle=document.querySelector('#stream_toggle');
      toggle.checked=stream;
      toggle.dispatchEvent(new Event('change',{bubbles:true}));
    },streamFixture);
    for(const player of [host,guest]){
      const round=player.page.locator('.mm-inline-round');await round.locator('>summary:not([aria-disabled="true"])').click();
      await player.page.locator('.mm-inline-action [data-field="action"]').fill(player===host?'房主查看车票':'成员查看车票');
      await player.page.locator('.mm-inline-action [data-act="action"]').click();
    }
    await host.page.getByText('重试这一轮',{exact:true}).waitFor();
    await host.page.waitForFunction(()=>SillyTavern.getContext().chat.every(row=>
      !row.extra?.miemie_lobby_native_attempt&&!row.mes?.includes('miemie-lobby-action:')));
    assert.equal(await host.page.evaluate(()=>window.fixtureNativeRound.starts),1);
    const failure=await host.page.locator('.mm-inline-action').innerText();
    console.log('Model failure reported by lobby:',await host.page.locator('.mm-inline-action .mm-notice').innerText());
    assert.match(failure,/超时（524）/);
    const feedback=host.page.locator('.mm-inline-action > .mm-action-feedback');
    assert.ok(await feedback.evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().top));
    const beforeCopy=await dormantAction.boundingBox();
    assert.equal(await guest.page.getByRole('button',{name:'复制失败诊断'}).count(),0);
    await host.page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{window.__copiedFailure=text;}
    }}));
    await host.page.getByRole('button',{name:'复制失败诊断'}).click();
    await feedback.getByText(/诊断已复制/).waitFor();
    const diagnosticReceipt=feedback.locator('[data-act="copy-diagnostic"] .mm-command-badge');
    assert.equal(await diagnosticReceipt.innerText(),'已复制');
    await diagnosticReceipt.waitFor({state:'detached',timeout:3500});
    assert.equal(await feedback.getByRole('button',{name:'复制失败诊断',exact:true}).count(),1);
    assert.match(await feedback.locator('.mm-notice').innerText(),/超时（524）/);
    assert.deepEqual(await dormantAction.boundingBox(),beforeCopy);
    await host.page.setViewportSize({width:390,height:810});
    assert.ok(await feedback.evaluate(el=>{
      const bounds=el.getBoundingClientRect(),panel=el.parentElement.getBoundingClientRect();
      return bounds.top>=0&&bounds.left>=0&&bounds.right<=innerWidth&&bounds.bottom<=panel.top;
    }));
    await host.page.setViewportSize(desktop);
    const report=JSON.parse(await host.page.evaluate(()=>window.__copiedFailure));
    assert.equal(report.最近失败.length,1);
    assert.deepEqual(report.最近失败[0].席位,['user0','user1']);
    assert.ok(report.最近失败[0].请求);
    assert.equal(report.最近失败[0].生成步骤,'请求传输');
    assert.equal(report.最近失败[0].传输.流式,streamFixture);
    assert.ok(!JSON.stringify(report).includes(cardSecret));
    await host.page.getByText('重试这一轮',{exact:true}).click();await guest.page.waitForFunction(()=>{
      const c=SillyTavern.getContext(),rows=c.chat.filter(m=>m.extra?.miemie_lobby_result);
      const rendered=[...document.querySelectorAll('#chat > .mes[mesid] .mes_text')].filter(e=>e.innerText.includes('共同剧情测试'));
      return rows.length===1&&rendered.length===1&&rendered[0].innerText.includes('来宾专属');
    }).catch(async err=>{const state=await guest.page.evaluate(()=>({
      native:SillyTavern.getContext().chat.map(m=>[m.extra?.miemie_lobby_result,m.mes.slice(0,60)]),
      meta:SillyTavern.getContext().chatMetadata?.miemie_room_id,frame:document.querySelectorAll('iframe[sandbox="allow-scripts"][hidden]').length, rendered:[...document.querySelectorAll('#chat > .mes')].map(e=>[e.getAttribute('mesid'),e.querySelector('.mes_text')?.innerText?.slice(0,80),e.querySelector('textarea')?.outerHTML.slice(0,200)])
    }));throw Error(JSON.stringify({state,errors:errors.slice(-12)}),{cause:err});});
    if(process.env.MIEMIE_NATIVE_SCREENSHOT)await guest.page.screenshot({path:process.env.MIEMIE_NATIVE_SCREENSHOT});
    const shown=await story.innerText();assert.match(shown,/来宾专属/);assert.doesNotMatch(shown,/房主专属/);
    await host.page.waitForFunction(()=>SillyTavern.getContext().chat.some(row=>row.extra?.miemie_lobby_result));
    const nativeRows=await host.page.evaluate(()=>{
      const rows=SillyTavern.getContext().chat;
      return {
        actions:rows.filter(row=>row.extra?.miemie_lobby_action).length,
        results:rows.filter(row=>row.extra?.miemie_lobby_result).map(row=>row.mes),
        pending:rows.filter(row=>row.extra?.miemie_lobby_native_attempt).length,
        events:window.fixtureNativeRound,
      };
    });
    assert.equal(nativeRows.actions,1);
    assert.equal(nativeRows.results.length,1);
    assert.equal(nativeRows.pending,0);
    assert.equal(nativeRows.events.starts,2);
    assert.equal(nativeRows.events.received.length,1);
    // Both fixtures submit plain text. Mixed mode keeps it public and uses
    // native send. Hidden mode projects the private action off-chat, then
    // writes only the host's visible reply through the extension event.
    assert.equal(nativeRows.events.received[0].type,mixed?'normal':'extension');
    assert.equal(nativeRows.events.received[0].text,nativeRows.results[0]);
    assert.match(nativeRows.events.received[0].text,/房主专属/);
    if(!mixed)assert.doesNotMatch(JSON.stringify(nativeRows),/成员查看车票|房主查看车票/);
    assert.doesNotMatch(JSON.stringify(nativeRows),/来宾专属/);
    assert.ok(await guest.page.evaluate(()=>window.__roomObserverCount>0),'原生全局监听器能观察联机楼层');
    assert.equal(modelRequests.length,2);
    assert.deepEqual(modelRequests.map(row=>row.stream),[streamFixture,streamFixture]);
    for(const request of modelRequests){
      const serialized=JSON.stringify(request);
      for(const i of [0,1,2])assert.ok(serialized.includes('LOBBY_IMPORTED_WORLD_ENTRY_'+i),'房主模型请求缺少世界书 '+i);
    }
    assert.doesNotMatch(shown,/成员本地规则误入联机/);
    await guest.open();await guest.click('leave');await guest.page.locator('[data-confirm-accept]').click();

    await guest.page.waitForFunction(()=>!document.querySelector('.mm-isolated-dialogue')&&!document.querySelector('.mm-seat.mine'));
    await guest.page.waitForFunction(id=>SillyTavern.getContext().getCurrentChatId()===id,before.chat);
    assert.deepEqual(await state(),stored);
    assert.deepEqual(await roomCache(),cached);
    const id=cached.find(key=>!oldCache.includes(key)).slice('isolated:'.length);
    const row=guest.main.locator('[data-room-row="'+id+'"]');
    await guest.click('open:library');
    const library=guest.main.locator('.mm-room-library');
    await assertInset(library,guest.main);
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await guest.main.screenshot({path:'test-results/room-library.png'});
    await row.locator('[data-act^="browse-room:"]').click();
    const archive=library.locator('.mm-sync-archive');
    await archive.getByText('本机存档',{exact:true}).waitFor();
    await archive.getByRole('heading',{name:'房间资源',exact:true}).waitFor();
    await assertInset(archive,library);
    assert.deepEqual(await archive.evaluate(node=>[getComputedStyle(node).borderTopWidth,getComputedStyle(node).borderTopColor]),syncFrame);
    // The home dock also contains Join/Create. Check the visible archive's own dock.
    assert.equal(await archive.locator('footer button').count(),1);
    assert.equal(await archive.getByRole('button',{name:'返回我的房间',exact:true}).isVisible(),true);
    for(const entry of ['join','create'])assert.equal(await guest.main.locator('.mm-main-body > footer [data-act="entry:'+entry+'"]').count(),1);
    await archive.getByRole('button',{name:/对话绑定/}).click();
    await archive.getByRole('heading',{name:'对话绑定',exact:true}).waitFor();
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await archive.screenshot({path:'test-results/sync-center-archive.png'});

    const personalState=()=>guest.page.evaluate(()=>({
      cards:SillyTavern.getContext().characters.map(card=>card.avatar).sort(),
      books:TavernHelper.getWorldbookNames().slice().sort(),
      globalBooks:TavernHelper.getGlobalWorldbookNames().slice().sort(),
      presets:TavernHelper.getPresetNames().slice().sort(),
    }));
    const priorPersonal=await personalState();
    const resourceDialog=archive.locator('.mm-sync-resource-detail');
    const importCurrent=async(name)=>{
      await assertInset(resourceDialog,archive);
      const bounds=await resourceDialog.boundingBox();
      await resourceDialog.getByRole('button',{name:'导入到我的酒馆',exact:true}).click();
      await resourceDialog.getByText('已导入个人酒馆 · '+name,{exact:true}).waitFor()
        .catch(async error=>{throw Error(await resourceDialog.innerText(),{cause:error});});
      assert.deepEqual(await resourceDialog.boundingBox(),bounds);
      await resourceDialog.getByRole('button',{name:'返回',exact:true}).click();
    };
    await archive.getByText(fixtureBooks[2],{exact:true}).click();
    const archivedBook=resourceDialog.locator('.mm-sync-detail-file[open]');
    await archivedBook.getByText('地图秘密',{exact:true}).click();
    await archivedBook.getByText('LOBBY_IMPORTED_WORLD_ENTRY_2',{exact:true}).waitFor();
    assert.deepEqual(await personalState(),priorPersonal);
    await importCurrent(fixtureBooks[2]);
    const oneBook=await personalState();
    assert.deepEqual({...oneBook,books:priorPersonal.books},priorPersonal);
    assert.deepEqual(oneBook.books.filter(name=>!priorPersonal.books.includes(name)),[fixtureBooks[2]]);
    await archive.getByRole('button',{name:/^角色卡/}).click();
    await archive.getByText(fixtureBooks[0],{exact:true}).click();
    await resourceDialog.getByRole('heading',{name:fixtureCard,exact:true}).waitFor();
    await assertInset(resourceDialog,archive);
    assert.ok(await resourceDialog.getByText('同步测试脚本',{exact:true}).isVisible());
    assert.deepEqual(await resourceDialog.locator('footer button').allTextContents(),['返回']);
    assert.ok(await resourceDialog.getByRole('button',{name:'导入到我的酒馆',exact:true}).isVisible());
    assert.deepEqual((await resourceDialog.locator('.mm-reader-entry-name strong').allTextContents()).slice(0,2),['旧档案 2','站台档案']);
    await resourceDialog.locator('.mm-sync-detail-file[open]').getByRole('searchbox').fill('银色车票');
    await resourceDialog.getByText('站台档案',{exact:true}).click();
    await resourceDialog.getByText('命中全部副关键词',{exact:true}).waitFor();
    const cardReader=resourceDialog.locator('.mm-sync-detail-file').first();
    await cardReader.locator('>summary').click();
    await cardReader.getByRole('heading',{name:'角色描述',exact:true}).waitFor();
    await cardReader.getByText(cardSecret,{exact:true}).waitFor();
    await cardReader.locator('>summary').click();
    await importCurrent(fixtureCard);
    const withCard=await personalState();
    assert.equal(withCard.cards.length,priorPersonal.cards.length+1);
    assert.deepEqual(withCard.books.filter(name=>!oneBook.books.includes(name)).sort(),fixtureBooks.slice(0,2).sort());
    assert.deepEqual({...withCard,cards:oneBook.cards,books:oneBook.books},oneBook);
    if(useLargeBook){
      const fingerprint=page=>page.evaluate(async name=>{
        const ctx=SillyTavern.getContext();
        const response=await fetch('/api/worldinfo/get',{method:'POST',headers:ctx.getRequestHeaders(),body:JSON.stringify({name})});
        if(!response.ok)throw Error('读取已保存的世界书失败 '+response.status);
        const entries=Object.values((await response.json()).entries);
        const bytes=new TextEncoder().encode(entries.find(e=>e.comment==='大型资源回归').content);
        return {count:entries.length,bytes:bytes.length,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))};
      },fixtureBooks[0]);
      const original=await fingerprint(host.page);
      assert.equal(original.count,totalBookEntries);
      assert.equal(original.bytes,272*64*1024);
      assert.deepEqual(await fingerprint(guest.page),original,'来宾导入后的大世界书应与房主内容一致');
      trace('Verified persisted 17 MiB world entry on both hosts');
    }
    const importedAvatar=withCard.cards.find(avatar=>!oneBook.cards.includes(avatar));
    const imported=await guest.page.evaluate(avatar=>{
      const c=SillyTavern.getContext();
      return {bindings:TavernHelper.getCharWorldbookNames(avatar),extensions:c.characters.find(card=>card.avatar===avatar).data.extensions};
    },importedAvatar);
    assert.deepEqual(imported.bindings,{primary:fixtureBooks[0],additional:[fixtureBooks[1]]});
    assert.ok(imported.extensions.tavern_helper?.scripts?.some(script=>script.name==='同步测试脚本')||
      imported.extensions.TavernHelper_scripts?.some(script=>script.name==='同步测试脚本'));
    await archive.getByRole('button',{name:/^预设/}).click();
    await archive.getByText('预设状态栏正则',{exact:true}).click();
    await resourceDialog.getByRole('heading',{name:fixturePreset,exact:true}).waitFor();
    await assertInset(resourceDialog,archive);
    if(process.env.MIEMIE_SYNC_SCREENSHOTS)
      await guest.main.screenshot({path:'test-results/sync-archive-preset-detail.png'});
    const regexReader=resourceDialog.locator('.mm-sync-detail-file[open]');
    await regexReader.getByRole('heading',{name:'匹配表达式',exact:true}).waitFor();
    await regexReader.getByText('FIXTURE_PRESET_NEVER_MATCH',{exact:true}).waitFor();
    await importCurrent(fixturePreset);
    const withPreset=await personalState();
    const copiedPreset=withPreset.presets.find(name=>!withCard.presets.includes(name));
    assert.ok(copiedPreset?.startsWith(fixturePreset+' · '));
    assert.deepEqual({...withPreset,presets:withCard.presets},withCard);
    const rule=await guest.page.evaluate(name=>TavernHelper.getPreset(name).extensions.regex_scripts.find(rule=>(rule.script_name??rule.scriptName)==='预设状态栏正则'),copiedPreset);
    assert.equal(rule.find_regex??rule.findRegex,'FIXTURE_PRESET_NEVER_MATCH');
    await archive.getByText('预设状态栏正则',{exact:true}).click();
    await resourceDialog.getByRole('heading',{name:fixturePreset,exact:true}).waitFor();
    await importCurrent(fixturePreset);
    assert.deepEqual(await personalState(),withPreset,'重复导入不得创建副本或改动玩家的同名预设');
    await guest.click('library-back');
    await host.open();
    await host.click('suspend-host');
    await host.page.waitForFunction(ref=>SillyTavern.getContext().getCurrentChatId()===ref,originalChat);
    await row.getByText(/主机离线/).waitFor({timeout:35000});
    assert.equal(await row.locator('[data-act^="resume-room:"]').isEnabled(),false);trace('Verified offline A');
    const listState=await host.page.evaluate(async original=>{
      const st=await import('/script.js');await st.displayPastChats();
      return [...document.querySelectorAll('#select_chat_div .select_chat_block_wrapper')].map(row=>({
        name:row.querySelector('.select_chat_block').getAttribute('file_name').replace(/\.jsonl$/i,''),hidden:getComputedStyle(row).display==='none'
      })).filter(row=>row.name===original||row.name.startsWith('联机 · '));
    },originalChat);
    assert.ok(listState.some(row=>row.name===originalChat&&!row.hidden));
    assert.ok(listState.some(row=>row.name==='联机 · '+id&&row.hidden));
    await guest.click('room-page-close');
    await host.page.evaluate(async()=>{await TavernHelper.createChatMessages([{role:'user',message:'候选续局历史测试'}]);});
    await host.click('entry:create');
    await host.main.locator('[data-field="title"]').fill('第二间测试房');
    assert.equal(await host.main.locator('[data-field="historyMode"]').count(),0);
    await host.click('host');
    const otherCode=await host.main.locator('.mm-invite').inputValue();
    await guest.main.locator('[data-detail="network"] summary').click();
    await guest.main.locator('[data-field="network"]').fill(JSON.stringify(network));
    assert.ok(await guest.main.locator('[data-field="network"]').inputValue()===JSON.stringify(network),'Local guest network configuration was not entered');
    await guest.main.locator('[data-detail="network"] summary').click();
    await guest.main.locator('[data-field="invite"]').fill(otherCode);
    await guest.click('join');
    assert.equal(await guest.main.locator('[data-room-character]').count(),0);
    await installed.or(approval).or(failed).first().waitFor();
    assert.equal(await approval.count(),0);
    assert.ok(await installed.isVisible(),await guest.main.innerText());
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat.some(m=>m.mes==='候选续局历史测试'))
      .catch(async error=>{throw Error((await guest.main.innerText()).slice(-800),{cause:error});});
    const otherId=await guest.page.evaluate(()=>SillyTavern.getContext().chatMetadata.miemie_room_id);
    assert.notEqual(otherId,id);
    const secondRoomCard=await guest.page.evaluate(()=>{const c=SillyTavern.getContext();return c.characters[c.characterId].avatar;});
    assert.notEqual(secondRoomCard,firstRoomCard);
    assert.notEqual(secondRoomCard,carrier);
    await guest.click('leave');await guest.page.locator('[data-confirm-accept]').click();
    await guest.click('open:library');
    // A fresh presence probe for each room can finish in either order. A pending
    // check must not forbid a join. Assert both resolved states and their actions.
    const otherRow=guest.main.locator('[data-room-row="'+otherId+'"]');
    // The two labels must coexist. Resolving separate locators could combine
    // a stale "offline" paint from A with B's later "online" paint.
    const bothResolved=guest.main.locator('.mm-library-rooms')
      .filter({has:guest.page.locator('[data-room-row="'+id+'"]').getByText('主机离线',{exact:true})})
      .filter({has:guest.page.locator('[data-room-row="'+otherId+'"]').getByText('主机在线',{exact:true})});
    await bothResolved.waitFor({timeout:35000});
    const availability=await bothResolved.evaluate((list,ids)=>ids.map(key=>{
      const row=[...list.querySelectorAll('[data-room-row]')].find(el=>el.dataset.roomRow===key);
      return [row.querySelector('[data-available]').textContent,row.querySelector('[data-act^="resume-room:"]').disabled];
    }),[id,otherId]);
    assert.deepEqual(availability,[['主机离线',true],['主机在线',false]]);
    trace('Verified simultaneous presence and resume controls for both rooms');
    assert.equal(await otherRow.locator('[data-act^="resume-room:"]').isEnabled(),true);
    assert.equal(await row.locator('[data-act^="resume-room:"]').isEnabled(),false);
    // Rename the original single-player chat while the host stays inside the
    // room. This reproduces the failed fallback without touching personal data.
    const renameChat=async(original,renamed)=>host.page.evaluate(async ({original,renamed,fixtureCard})=>{
      const c=SillyTavern.getContext();
      const avatar=c.characters.find(card=>card.name===fixtureCard)?.avatar;
      if(!avatar)throw Error('缺少联机测试角色');
      const response=await fetch('/api/chats/rename',{method:'POST',headers:c.getRequestHeaders(),
        body:JSON.stringify({avatar_url:avatar,original_file:original+'.jsonl',renamed_file:renamed+'.jsonl',is_group:false})});
      return {ok:response.ok,data:await response.json()};
    },{original,renamed,fixtureCard});
    const renamedOrigin=fixtureCard+' - renamed origin';
    assert.equal((await renameChat(originalChat,renamedOrigin)).ok,true);
    await host.click('suspend-host');
    await host.page.waitForFunction(()=>!SillyTavern.getContext().getCurrentChatId());
    assert.equal(await host.main.getByText(/找不到这段联机对话|暂时无法恢复/).count(),0);
    await host.click('open:library');
    await host.main.locator('[data-act="resume-room:'+otherId+'"]').waitFor();
    await host.click('resume-room:'+id);
    assert.equal((await renameChat(renamedOrigin,originalChat)).ok,true,'旧名称不能在退房时被新建');
    await row.getByText(/主机在线/).waitFor({timeout:35000});
    await guest.main.locator('[data-room-row="'+otherId+'"]').getByText(/主机离线/).waitFor({timeout:35000});
    await guest.click('delete-room:'+otherId);
    await library.locator('[data-confirm-accept]').click();
    await guest.main.locator('[data-room-row="'+otherId+'"]').waitFor({state:'detached'});
    await guest.click('delete-room:'+id);await guest.page.locator('[data-confirm-accept]').click();
    await row.waitFor({state:'detached'});
    assert.deepEqual(await roomCache(),oldCache);
    const remaining=(await state()).cards;
    assert.ok(!remaining.includes(firstRoomCard)&&!remaining.includes(secondRoomCard));
    assert.ok(before.cards.every(card=>remaining.includes(card)));
    await guest.page.evaluate(async({carrier,id,otherId,original})=>{
      const c=SillyTavern.getContext();
      async function read(file_name){
        const response=await fetch('/api/chats/get',{method:'POST',headers:c.getRequestHeaders(),body:JSON.stringify({avatar_url:carrier,file_name})});
        if(!response.ok)throw Error('查询验收聊天文件失败');
        return response.json();
      }
      for(const roomId of [id,otherId])if((await read('联机 · '+roomId)).length)throw Error('房间聊天仍然存在');
      if(!(await read(original)).length)throw Error('原个人聊天丢失');
    },{carrier,id,otherId,original:before.chat});
    assert.equal(await guest.page.evaluate(()=>SillyTavern.getContext().characters.some(c=>c.data?.extensions?.miemie_personal_import)),true);
    console.log('PASS isolated live Tavern: real room, selected opening, both display rules, dedicated guest cards, return, reopen, leave, safe deletion');
  }else{
  async function join() {
    await guest.main.locator('[data-field="invite"]').fill(code);
    await guest.main.locator('[data-field="password"]').fill(fixturePassword);
    await guest.click('join');
    await guest.main.locator('.mm-roomhead, .mm-notice').first().waitFor();
    const notice = guest.main.locator('.mm-notice:visible');
    if (await notice.count()) throw Error(await notice.innerText());
    assert.match(await guest.main.locator('.mm-room-intro').innerText(), /公开简介 <img.*轮流搜查车厢.*灯光忽明忽暗/s);
    assert.equal(await guest.main.locator('.mm-room-intro img').count(), 0);
    assert.ok(!(await guest.main.innerText()).includes(cardSecret));
    const confirmMap=guest.main.locator('[data-act="map-confirm"]');
    await guest.main.getByText(/地图已同步|随包脚本可在你的酒馆中运行/).first().waitFor();
    if(await confirmMap.isVisible()){
      assert.equal(await guest.main.locator('[data-act="ready"]').isDisabled(),true);
      assert.equal(await guest.page.evaluate(()=>!!window.__miemieFixtureCardScript),false);
      assert.match(await guest.main.innerText(),/同步测试脚本|角色正则/);
      await confirmMap.click();
      await guest.page.locator('.TH-popup .popup-button-ok:visible').click();
      await guest.open();
    }
    await guest.main.getByText('地图已同步 · 联机对话已打开').waitFor();
    const opening=guest.page.locator('#chat > .mes[mesid="0"] .mes_text');
    assert.match(await opening.innerText(),/FIXTURE_CARD_RENDERED.*FIXTURE_PRESET_RENDERED/);
    assert.match(await guest.page.evaluate(()=>SillyTavern.getContext().chat[0].mes),/FIXTURE_PRESET_NEVER_MATCH/);
    assert.equal(await guest.main.getByRole('region',{name:'联机对话'}).count(),1);
    await guest.page.waitForFunction(()=>window.__miemieFixtureCardScript);
    assert.deepEqual(await guest.page.evaluate(async ({secret,preset})=>{
      const c=SillyTavern.getContext(),card=c.characters[c.characterId];
      const {primary,additional}=TavernHelper.getCharWorldbookNames('current');
      const books=[primary,...additional,TavernHelper.getChatWorldbookName('current')];
      return {card:card.data.description.includes(secret)&&card.data.creator_notes.length>=56000,
        books:await Promise.all(books.map(async (book,i)=>(await TavernHelper.getWorldbook(book)).some(x=>x.content==='LOBBY_IMPORTED_WORLD_ENTRY_'+i))),
        bookNames:books,preset:TavernHelper.getPreset(preset).extensions.regex_scripts.some(r=>r.script_name==='预设状态栏正则'),
        regex:card.data.extensions.regex_scripts.some(x=>x.scriptName==='同步测试正则')&&TavernHelper.isCharacterTavernRegexesEnabled(),
        locked:document.querySelector('#send_textarea').readOnly};
    },{secret:cardSecret,preset:fixturePreset}),{card:true,books:[true,true,true],
      bookNames:fixtureBooks,preset:true,regex:true,locked:true});
  }
  await join();
  await guest.click('leave');
  await guest.page.locator('[data-confirm-cancel]').click();
  assert.equal(await guest.main.locator('.mm-seat.mine').count(),1);
  await guest.click('leave');
  await guest.page.locator('[data-confirm-accept]').click();
  await host.main.locator('.mm-seat').nth(1).getByText('等待队友').waitFor();
  await join();
  assert.equal(guestAvatarWrites,1);
  await guest.page.evaluate(()=>{
    const scoped=TavernHelper.getScriptTrees({type:'character'});
    const script=scoped.find(script=>script.name==='同步测试脚本');
    if(Object.keys(script.data).length)throw Error('Host script data reached guest');
    TavernHelper.replaceScriptTrees(scoped.map(entry=>entry.id===script.id?{...entry,data:{fixture:'FIXTURE_GUEST_LOCAL'}}:entry),{type:'character'});
  });
  await host.page.evaluate(async ({book,preset})=>{
    const c=SillyTavern.getContext(),data=await c.loadWorldInfo(book);
    data.entries[Object.keys(data.entries)[0]].content='LOBBY_LIVE_MAP_UPDATE';
    await c.saveWorldInfo(book,data,true);
    await TavernHelper.updateCharacterWith('current',card=>{
      card.description+=' LOBBY_LIVE_CARD_UPDATE';
      return card;
    });
    const updated=TavernHelper.getPreset('in_use');
    updated.extensions.regex_scripts[0].replace_string='LOBBY_LIVE_PRESET_UPDATE';
    await TavernHelper.createOrReplacePreset(preset,updated);
    TavernHelper.loadPreset(preset);
  },{book:fixtureBooks[2],preset:fixturePreset});
  await guest.click('map-confirm');
  await guest.main.getByText('地图已同步 · 联机对话已打开').waitFor();
  assert.match(await guest.page.locator('#chat > .mes[mesid="0"] .mes_text').innerText(),/FIXTURE_CARD_RENDERED.*LOBBY_LIVE_PRESET_UPDATE/);
  await verifySwipePickerGate(guest,true);
  assert.equal(await guest.page.evaluate(()=>TavernHelper.getScriptTrees({type:'character'}).find(script=>script.name==='同步测试脚本').data.fixture),'FIXTURE_GUEST_LOCAL');
  assert.equal(guestAvatarWrites,1);
  assert.deepEqual(await guest.page.evaluate(async ({book,preset})=>{
    const c=SillyTavern.getContext();
    return [(await TavernHelper.getWorldbook(book))[0].content,c.characters[c.characterId].description.includes('LOBBY_LIVE_CARD_UPDATE'),
      TavernHelper.getPreset(preset).extensions.regex_scripts[0].replace_string];
  },{book:fixtureBooks[2],preset:fixturePreset}),['LOBBY_LIVE_MAP_UPDATE',true,'LOBBY_LIVE_PRESET_UPDATE']);
  await guest.click('ready');
  await host.click('start');
  await host.page.getByRole('button', {name:'踏入故事'}).click();
  await guest.page.getByRole('button', {name:'踏入故事'}).click();
  await host.main.waitFor({state:'hidden'});
  await guest.main.waitFor({state:'hidden'});
  const action = player => player.page.locator('.mm-inline-action');
  const actionClick = (player, name) => action(player).locator('[data-act="' + name + '"]').click();
  async function openRound(player) {
    if(await player.main.isVisible()){
      await player.main.locator('footer [data-act="close"]').click();
      await player.main.waitFor({state:'hidden'});
    }
    await action(player).waitFor();
    const round=action(player).locator('.mm-inline-round');
    if(!await round.evaluate(node=>node.open)){
      const overlay=player.page.locator('.TH-popup:visible');
      if(player===host&&await overlay.filter({hasText:fixtureCard+'.png'}).count()){
        await overlay.filter({hasText:fixtureCard+'.png'}).getByRole('button',{name:'取消'}).click();
      }
      await round.locator('> summary').click();
    }
  }

  await openRound(host);
  assert.equal(await host.page.locator('#send_form').isHidden(),true);
  assert.equal(await action(host).evaluate(node=>node.previousElementSibling?.id),'send_form');
  assert.equal(await host.page.locator('[data-lobby-tool="action"]').count(),0);
  const hostInput=action(host).locator('[data-field="action"]');
  await hostInput.fill(mixed?'房主先调查座位'+secretAction+'，再敲门。':'房主先调查座位');
  if(process.env.MIEMIE_ACTION_SCREENSHOT)await action(host).screenshot({path:process.env.MIEMIE_ACTION_SCREENSHOT});
  if(mixed){
    await hostInput.evaluate((input,secret)=>{const start=input.value.indexOf(secret);input.setSelectionRange(start,start+secret.length);},secretAction);
    await actionClick(host,'hide-action-text');
    assert.match(await hostInput.inputValue(),/~~密室里的试验密令~~/);
    assert.equal(await action(host).locator('[data-action-preview] [data-mask-length]').getAttribute('data-mask-length'),String(secretAction.length));
  }
  await actionClick(host, 'action');
  await host.page.evaluate(chat => SillyTavern.getContext().openCharacterChat(chat), 'Unrelated test chat ' + Date.now());
  await host.page.waitForFunction(()=>!document.querySelector('#send_textarea').readOnly);
  assert.equal(await host.page.locator('#send_form').isVisible(),true);
  assert.notEqual(await host.page.evaluate(() => SillyTavern.getContext().getCurrentChatId()), originalChat);
  async function returnToChat() {
    await linkedChat.getByRole('status').filter({hasText:'已切离'}).waitFor();
    assert.notEqual(await linkedChat.locator('small').textContent(),originalChat);
    await linkedChat.getByRole('button',{name:'返回联机对话'}).click();
    await host.main.waitFor({state:'hidden'});
    assert.deepEqual(await host.page.evaluate(()=>{
      const c=SillyTavern.getContext();
      return [c.characters[c.characterId].name,c.getCurrentChatId()];
    }),[fixtureCard,originalChat]);
    await host.page.waitForFunction(()=>document.querySelector('#send_textarea').readOnly);
  }
  async function openSideCard() {
    await host.page.evaluate(async name=>{
      const c=SillyTavern.getContext();
      const index=c.characters.findIndex(card=>card.name===name);
      await c.selectCharacterById(index);
      if(String(SillyTavern.getContext().characterId)!==String(index))throw Error('Failed to switch cards');
    },sideCard);
    await host.page.waitForFunction(()=>!document.querySelector('#send_textarea').readOnly);
    await verifySwipePickerGate(host,false);
  }
  await host.open();
  await returnToChat();
  await openSideCard();
  await host.open();
  await returnToChat();
  await openSideCard();
  await openRound(guest);
  if(mixed){
    assert.match(await action(guest).innerText(),/房主先调查座位/);
    assert.ok(!(await action(guest).innerText()).includes(secretAction));
    assert.equal(await action(guest).locator('[data-action-seat="0"] [data-mask-length]').getAttribute('data-mask-length'),String(secretAction.length));
  }
  await action(guest).locator('[data-field="action"]').fill(mixed?'来宾查看车门~~'+guestSecret+'~~':'来宾查看车门');
  await actionClick(guest, 'action');
  await action(host).waitFor({state:'detached'});
  assert.match(await action(guest).innerText(), /等待房主返回联机聊天/);
  assert.equal(modelRequests.length, 0);

  // Reload both pages while the host has the wrong chat selected.
  await host.reload();
  await host.page.evaluate(()=>window.MieMieMultiplayerLobby.registerRoundProcessor({
    id:'test-polisher',name:'润色测试',
    process({raw,kind,defer}){
      if(kind==='reroll')return raw.replace('共同剧情测试。','重 Roll 后的剧情。');
      window.finishFixturePolish=()=>deferred.complete(raw.replace('共同剧情测试。','润色后的剧情。'));
      const deferred=defer();
    },
  }));
  await host.click('open:library');
  await host.main.locator('[data-act^="resume-room:"]').click();
  assert.equal(await host.main.locator('.mm-invite').inputValue(), code);
  await linkedChat.getByRole('button',{name:'返回联机对话'}).waitFor();
  await guest.reload();
  await guest.click('open:library');
  assert.equal(await guest.main.locator('[data-field="resumePassword"]').inputValue(), '');
  await guest.main.locator('[data-field="resumePassword"]').fill(fixturePassword);
  await guest.main.locator('[data-act^="resume-room:"]').click();
  await guest.main.locator('.mm-seat.mine').filter({hasText:'来宾测试身份'}).waitFor();
  await guest.main.getByText('地图已同步 · 联机对话已打开').waitFor();
  assert.match(await guest.main.locator('.mm-room-intro').innerText(), /轮流搜查车厢/);
  assert.equal(await guest.page.evaluate(password => JSON.stringify(sessionStorage).includes(password), fixturePassword), false);
  await host.page.setViewportSize({width:390,height:844});
  assert.equal(await linkedChat.evaluate(card=>card.scrollWidth===card.clientWidth),true);
  await returnToChat();
  await host.page.setViewportSize({width:1100,height:950});
  await host.page.evaluate(async newEngine => {
    const st = await import('/script.js');
    SillyTavern.getContext().powerUserSettings.experimental_macro_engine = newEngine;
    document.querySelector('#main_api').value = 'openai';
    document.querySelector('#main_api').dispatchEvent(new Event('change', {bubbles: true}));
    st.setOnlineStatus('Valid');
    const oai = await import('/scripts/openai.js');
    Object.assign(oai.oai_settings, {chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18795/v1', custom_model: 'fixture', stream_openai: false});
  }, newEngine);

  await openRound(host);
  await action(host).getByText('等待脚本处理后同步').waitFor();
  assert.equal(await guest.page.evaluate(()=>SillyTavern.getContext().chat.some(message=>message.extra?.miemie_lobby_result)),false);
  await host.page.evaluate(()=>window.finishFixturePolish());
  await openRound(guest);
  for(const player of [host,guest]){
    assert.equal(await action(player).locator('[data-detail=history],[data-action-history],.mm-story').count(),0);
    await player.page.waitForFunction(()=>SillyTavern.getContext().chat.some(m=>m.extra?.miemie_lobby_result&&m.mes.includes('润色后的剧情。')));
    await action(player).locator('.mm-action-section-title h3 + [data-act^="reroll:"]').waitFor();
  }
  const playerStatus=await guest.page.evaluate(()=>SillyTavern.getContext().chat.find(m=>m.extra?.miemie_lobby_result).mes.match(/<status>[\s\S]*?<\/status>/)?.[0]);
  assert.equal(playerStatus, '<status>来宾专属'+(testMoney?'\n💰持有金钱: 1650':'')+'</status>');
  assert.equal(modelRequests.length, 1);
  assert.match(JSON.stringify(modelRequests[0]), new RegExp(cardSecret));
  const actual=JSON.stringify(modelRequests[0]);
  if(mixed)assert.match(actual,/房主先调查座位.*来宾查看车门/s);
  for(const hidden of mixed?[secretAction,guestSecret]:['房主先调查座位','来宾查看车门']){
    assert.ok(actual.includes(Buffer.from(hidden).toString('base64')));
    assert.ok(!actual.includes(hidden));
  }
  console.log('PASS '+(mixed?'mixed':'hidden')+' actions: sender-side Base64 and actual outbound model request');
  await guest.page.waitForFunction(()=>SillyTavern.getContext().chat.some(message=>message.extra?.miemie_lobby_result));
  await host.page.waitForFunction(()=>SillyTavern.getContext().chat.some(message=>message.extra?.miemie_lobby_result));
  const guestNative=await guest.page.evaluate(()=>SillyTavern.getContext().chat.filter(message=>
    message.extra?.miemie_lobby_result||message.extra?.miemie_lobby_action).map(message=>message.mes));
  assert.match(guestNative.join('\n'),mixed?/来宾查看车门.*润色后的剧情。.*来宾专属/s:/█.*润色后的剧情。.*来宾专属/s);
  assert.doesNotMatch(guestNative.join('\n'),mixed?/密室里的试验密令|房主专属/:/房主先调查座位|来宾查看车门|房主专属/);
  const walletBalance = (player, amount) => player.page.waitForFunction(amount => {
    const messages=SillyTavern.getContext().chat.filter(message=>message.extra?.miemie_lobby_result);
    return messages.length===1&&messages[0].extra.miemie_lobby_money_revision&&messages[0].mes.includes('💰持有金钱: '+amount);
  }, amount);
  if(testMoney){
    const games=player=>player.page.getByRole('dialog',{name:'游戏室',exact:true});
    const game=(player,control)=>games(player).locator(`[data-game-act="${control}"]`);
    for(const player of [host,guest]) await action(player).locator('[data-act="open:games"]').press('Enter');
    await game(host,'stake').click();
    await game(host,'stake:500').click();
    await game(host,'open').click();
    for(const player of [host,guest]){
      await game(player,'ready').filter({hasText:'确认押注并准备'}).click();
      await game(player,'ready').filter({hasText:'取消准备'}).waitFor();
    }
    await game(host,'start').click();
    await game(guest,'table-menu').click();
    await games(guest).getByText('锁定 500',{exact:true}).waitFor();
    await game(guest,'resign').click();
    await guest.page.locator('[data-confirm-accept]').click();
    await walletBalance(host,'2500');
    await walletBalance(guest,'1150');
    for(const player of [host,guest]) await games(player).locator('[data-game-act="hide"],[data-game-act="story"]').click();
    await guest.reload();
    await guest.click('open:library');
    await guest.main.locator('[data-field="resumePassword"]').fill(fixturePassword);
    await guest.main.locator('[data-act^="resume-room:"]').click();
    await guest.main.getByText('地图已同步 · 联机对话已打开').waitFor();
    await walletBalance(guest,'1150');
    await openRound(guest);
    assert.equal(await action(guest).locator('[data-detail=history]').count(),0);
  }
  if(process.env.MIEMIE_TEST_COLLABORATION==='1'){
    await host.page.evaluate(()=>{
      window.statusRegistration=MieMieMultiplayerLobby.legacyV1.register({
        id:'fixture-polisher',name:'联机润色测试',version:'1.0.0',capabilities:['status'],
      });
      window.imageRegistration=MieMieMultiplayerLobby.legacyV1.register({
        id:'fixture-image',name:'联机生图测试',version:'1.0.0',capabilities:['image','status'],
      });
      const floor=window.statusRegistration.forMessage();
      if(floor.publishAttachment)throw Error('基础能力不应提供附件写入');
      floor.reportStatus('working','正在润色第 1 回合');
    });
    await action(guest).getByText(/正在润色第 1 回合/).waitFor();
    await host.page.evaluate(async ()=>{
      const c=SillyTavern.getContext(),id=c.chat.findIndex(message=>message.extra?.miemie_lobby_result);
      const floor=window.statusRegistration.forMessage(id);
      await TavernHelper.setChatMessages([{message_id:id,message:'扩展写回后的正文。\n\n<status>仅房主可见的编辑状态</status>'}]);
      floor.reportStatus('complete','润色完成');
    });
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat.some(m=>m.mes?.includes('扩展写回后的正文。')&&m.mes?.includes('来宾专属')));
    assert.equal(await guest.page.evaluate(()=>SillyTavern.getContext().chat.some(m=>m.mes?.includes('仅房主可见的编辑状态'))),false);
    await action(guest).getByText(/润色完成.*已送达 1\/1/s).waitFor();
    const first=await host.page.evaluate(async ()=>{
      const floor=window.imageRegistration.forMessage(),canvas=document.createElement('canvas');
      canvas.width=canvas.height=200;
      const context=canvas.getContext('2d'),pixels=context.createImageData(200,200);
      for(let offset=0;offset<pixels.data.length;offset+=4096){
        crypto.getRandomValues(pixels.data.subarray(offset,offset+4096));
      }
      context.putImageData(pixels,0,0);
      const file=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      window.fixtureImage=file;
      floor.reportStatus('working','正在生成插图');
      const entry=await floor.publishAttachment({path:'images/车站/插图.png',file});
      floor.reportStatus('complete','插图完成');
      return entry;
    });
    assert.ok(first.bytes>32768);
    await guest.page.locator('#chat .mm-lobby-native-attachments').getByRole('button',{name:'插图.png'}).click();
    const preview=guest.page.locator('.mm-attachment-preview:modal > .mm-attachment-card');
    assert.equal(await preview.locator('p').textContent(),first.path);
    const assetHash=()=>preview.locator('img').evaluate(async image=>{
      const blob=await (await fetch(image.src)).arrayBuffer();
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256',blob))].map(value=>value.toString(16).padStart(2,'0')).join('');
    });
    assert.equal(await assetHash(),first.hash);
    await preview.getByRole('button',{name:'返回'}).click();
    const narration=await host.page.evaluate(async ()=>{
      const voice=MieMieMultiplayerLobby.legacyV1.register({
        id:'fixture-narrator',name:'语音测试',version:'1.0.0',capabilities:['audio'],
      });
      const data=new ArrayBuffer(44+32000),wav=new DataView(data);
      const chunk=(at,text)=>Array.from(text).forEach((char,index)=>wav.setUint8(at+index,char.charCodeAt(0)));
      chunk(0,'RIFF');wav.setUint32(4,data.byteLength-8,true);chunk(8,'WAVE');chunk(12,'fmt ');
      wav.setUint32(16,16,true);wav.setUint16(20,1,true);wav.setUint16(22,1,true);
      wav.setUint32(24,16000,true);wav.setUint32(28,32000,true);wav.setUint16(32,2,true);
      wav.setUint16(34,16,true);chunk(36,'data');wav.setUint32(40,32000,true);
      return voice.forMessage().publishAttachment({path:'audio/车站/旁白.wav',file:new Blob([data],{type:'audio/wav'})});
    });
    await guest.page.locator('#chat .mm-lobby-native-attachments').getByRole('button',{name:'旁白.wav'}).click();
    assert.equal(await preview.locator('p').textContent(),narration.path);
    assert.equal(await preview.locator('audio').evaluate(async audio=>{
      const bytes=await (await fetch(audio.src)).arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);
      return [...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('');
    }),narration.hash);
    await preview.getByRole('button',{name:'返回'}).click();
    const native=await host.page.evaluate(async ()=>{
      const c=SillyTavern.getContext(),message=c.chat.find(m=>m.extra?.miemie_lobby_result);
      const data=await new Promise(resolve=>{
        const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(window.fixtureImage);
      });
      const response=await fetch('/api/images/upload',{method:'POST',headers:c.getRequestHeaders(),body:JSON.stringify({
        image:data,format:'png',filename:'collaboration-fixture',ch_name:'Lobby Native Fixture',
      })});
      if(!response.ok)throw Error('无法创建原生附件样本');
      const {path}=await response.json();
      message.extra.media=[{type:'image',url:path}];
      await c.saveChat();
      await c.eventSource.emit(c.eventTypes.MESSAGE_UPDATED,c.chat.indexOf(message));
      return path;
    });
    await guest.page.locator('#chat .mm-lobby-native-attachments').getByRole('button',{name:'collaboration-fixture.png'}).click();
    assert.equal(await preview.locator('p').textContent(),decodeURIComponent(native.replace(/^\//,'')));
    assert.equal(await assetHash(),first.hash);
    await preview.getByRole('button',{name:'返回'}).click();
    await guest.reload();
    await guest.click('open:library');
    await guest.main.locator('[data-field="resumePassword"]').fill(fixturePassword);
    await guest.main.locator('[data-act^="resume-room:"]').click();
    await guest.main.getByText('地图已同步 · 联机对话已打开').waitFor();
    await openRound(guest);
    assert.equal(await action(guest).locator('[data-detail=history]').count(),0);
    await guest.page.locator('#chat .mm-lobby-native-attachments').getByRole('button',{name:'插图.png'}).click();
    assert.equal(await assetHash(),first.hash);
    await preview.getByRole('button',{name:'返回'}).click();
    assert.match(await guest.page.evaluate(()=>SillyTavern.getContext().chat.find(m=>m.extra?.miemie_lobby_result).mes),/扩展写回后的正文/);
    console.log('PASS collaboration registration, live status, private-status redaction, native and registered images, audio, cached media after reconnect');
  }
  const guestOriginal=await guest.page.evaluate(()=>SillyTavern.getContext().getCurrentChatId());
  const reroll=action(host).locator('[data-act^="reroll:"]');
  await reroll.click();
  await host.page.locator('[data-confirm-accept]').click();
  try{await actionClick(guest,'vote:no');}catch(error){
    throw Error((await action(host).innerText())+'\n---\n'+(await action(guest).innerText()),{cause:error});
  }
  assert.equal(modelRequests.length,1);
  await reroll.click();
  await host.page.locator('[data-confirm-accept]').click();
  await actionClick(guest,'vote:yes');
  for(const player of [host,guest])await player.page.waitForFunction(()=>{
    const owned=SillyTavern.getContext().chat.filter(m=>m.extra?.miemie_lobby_result);
    return owned.length===1&&owned[0].extra.miemie_lobby_variant===1&&owned[0].mes.includes('重 Roll 后的剧情');
  });
  assert.equal(modelRequests.length,2);
  assert.doesNotMatch(JSON.stringify(modelRequests[1]),/润色后的剧情/);
  let beforeBranch;
  if(testMoney){
    await walletBalance(host,'2500');
    await walletBalance(guest,'1150');
    const model=JSON.stringify(modelRequests[1]);
    assert.match(model,/user0 余额 2500/);
    assert.match(model,/user1 余额 1150/);
    beforeBranch=await Promise.all([host,guest].map(player=>player.page.evaluate(
      ()=>SillyTavern.getContext().chat.find(message=>message.extra?.miemie_lobby_result).extra.miemie_lobby_money_revision)));
  }
  const replyId=await guest.page.evaluate(()=>SillyTavern.getContext().chat.findIndex(m=>m.extra?.miemie_lobby_result));
  const reply=guest.page.locator(`#chat > .mes[mesid="${replyId}"]`);
  const branchButton=reply.locator('.mes_create_branch');
  if(!await branchButton.isVisible())await reply.locator('.extraMesButtonsHint').click();
  await branchButton.click();
  await guest.page.getByText('发起分支投票',{exact:true}).waitFor();
  await guest.page.locator('[data-confirm-accept]').click();
  await actionClick(host,'vote:yes');
  for(const player of [host,guest])await player.page.waitForFunction(()=>{
    const c=SillyTavern.getContext();
    return c.getCurrentChatId().startsWith('咩咩联机分支 ')&&c.chatMetadata.miemie_lobby_branch
      &&c.chat.some(m=>m.extra?.miemie_lobby_variant===1);
  });
  assert.equal(await host.page.evaluate(()=>SillyTavern.getContext().chatMetadata.main_chat),originalChat);
  assert.equal(await guest.page.evaluate(()=>SillyTavern.getContext().chatMetadata.main_chat),guestOriginal);
  if(testMoney){
    for(const [index,player] of [host,guest].entries()){
      await walletBalance(player,index===0?'2500':'1150');
      const source=await player.page.evaluate(async ()=>{
        const c=SillyTavern.getContext();
        const request=await fetch('/api/chats/get',{method:'POST',headers:c.getRequestHeaders(),
          body:JSON.stringify({avatar_url:c.characters[c.characterId].avatar,file_name:c.chatMetadata.main_chat})});
        const history=await request.json();
        return history.find(message=>message.extra?.miemie_lobby_result).extra.miemie_lobby_money_revision;
      });
      assert.equal(source,beforeBranch[index]);
    }
    console.log('PASS real Tavern virtual money: writes both chats once, survives guest refresh, reroll, branch and preserves source chat');
  }
  await action(host).locator('[data-field=action][placeholder="你准备采取什么行动？"]').waitFor();
  assert.equal(await action(host).locator('[data-field=action]').inputValue(),'');
  assert.ok(await action(host).locator('[data-act=action]').isDisabled());
  assert.equal(modelRequests.length,2);
  await guest.open();
  await guest.click('leave');
  await guest.page.locator('[data-confirm-accept]').click();
  await host.open();
  await host.main.locator('.mm-seat').nth(1).getByText('离线 · 角色保留').waitFor();
  assert.equal(await guest.main.locator('[data-act="resume-guest"]').count(), 0);
  await host.click('suspend-host');
  await host.main.locator('.mm-lobby-dock-nav').waitFor();
  await host.page.waitForFunction(()=>!document.querySelector('#send_textarea').readOnly);
  await host.click('open:library');
  assert.ok(await host.main.locator('[data-act^="resume-room:"]').isEnabled());
  assert.deepEqual(errors, []);
  console.log('PASS two SillyTavern instances: map transfer, chat guard, shortcut across chats and cards, refresh and rejoin, preserved actions, host-only generation, private transcript');
  }
} finally {
  await browser?.close();
  signalServer?.close();
}
process.exit(0);
