import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium, webkit} from 'playwright';
import {PeerServer} from 'peer';

// Run against two disposable SillyTavern instances with Tavern Helper installed.
const {MIEMIE_HOST_TAVERN:hostOrigin, MIEMIE_GUEST_TAVERN:guestOrigin,
  MIEMIE_DIRECTOR_ARTIFACT:directorPath, MIEMIE_POLISHER_ARTIFACT:polisherPath}=process.env;
for(const origin of [hostOrigin,guestOrigin])assert.equal(new URL(origin).hostname,'127.0.0.1');
assert.notEqual(hostOrigin,guestOrigin);
assert.ok(directorPath&&polisherPath,'Set both official tool artifact paths');
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const metadata=await readJson('dist/MieMie-Extension-update.json');
const script=await readJson('dist/'+metadata.asset.name);
const director=await readJson(directorPath);
const polisher=await readJson(polisherPath);
const fixtureCard='Script sync V2 acceptance '+Date.now();
const fixturePreset='咩咩预设 '+fixtureCard;
const fixturePassword='test-room-password';
const outline='导演安排：队员走进旧车站。';
const draft='初稿：他们走到旧站台。';
const polished='润色：踏过雨水洇湿的石板，他们来到旧站台。';
const completion=content=>({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]});
const streamWriter=process.env.MIEMIE_TEST_STREAM==='1';
const probe={type:'script',name:'脚本同步 V2 验收扩展',enabled:true,content:
`
  const host=window.parent;
  const scriptId=getScriptId();
  const state={port:null,received:[],value:null,set(value){this.value=value;notify?.();}};
  let current,notify,closed=false;
  host.__syncProbe=state;
  async function attach(api){
    if(api?.apiVersion!==2||api===current||closed)return;
    current=api;
    state.port?.release();
    state.port=null;
    const port=await api.register({scriptId});
    if(api!==current||closed){port.release();return;}
    state.port=port;
    port.subscribe(envelope=>state.received.push(envelope));
    state.watch=()=>port.watch('status',()=>({data:state.value}),changed=>{notify=changed;return()=>{notify=null;};});
    const context=host.SillyTavern.getContext();
    port.watch('scene',()=>{
      const floor=host.SillyTavern.getContext().chat.findLast(message=>message.extra?.miemie_lobby_result);
      const scene=floor?.mes.split('<story_scene>')[1]?.split('</story_scene>')[0]??null;
      return {data:scene};
    },changed=>{
      const events=['CHARACTER_MESSAGE_RENDERED','MESSAGE_EDITED','MESSAGE_UPDATED'].map(name=>context.eventTypes[name]).filter(Boolean);
      for(const event of events)context.eventSource.on(event,changed);
      return ()=>{for(const event of events)context.eventSource.removeListener(event,changed);};
    },{role:'host'});
  }
  const attachSafely=api=>void attach(api).catch(error=>console.error('V2 fixture registration:',error));
  const defined=event=>attachSafely(event.detail);
  host.addEventListener('miemie:lobby:ready',defined);
  window.addEventListener('pagehide',()=>{
    closed=true;
    host.removeEventListener('miemie:lobby:ready',defined);
    state.port?.release();
    if(host.__syncProbe===state)delete host.__syncProbe;
  },{once:true});
  attachSafely(host.MieMieMultiplayerLobby);
`};
let signalServer,browser;
try {
  await new Promise(resolve => PeerServer({host: '127.0.0.1', port: 0, path: '/'}, server => {
    signalServer = server;
    resolve();
  }));
  const network = {host: '127.0.0.1', port: signalServer.address().port, path: '/', secure: false, config: {iceServers: []}};
  const engine=process.env.MIEMIE_LOBBY_BROWSER;
  browser=await (engine==='webkit'?webkit:chromium).launch(engine==='edge'?{channel:'msedge'}:{});
  const errors = [], modelRequests = [];

  async function client(origin, isHost) {
    const page = await browser.newPage({viewport: {width: 1100, height: 950}, reducedMotion: 'reduce'});
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => {errors.push(error.message);console.error('page error',error.message);});
    page.on('console', message=>{
      if(message.type()==='warning'&&message.text().startsWith('[咩咩联机大厅]'))
        console.warn(isHost?'房主':'来宾',message.text());
    });
    page.on('dialog', dialog => dialog.accept());
    const onboardingSelector = 'dialog[open]:has(.onboarding) .popup-button-ok';
    const onboarding = page.locator(onboardingSelector);
    const dismissOnboarding = () => page.evaluate(selector => document.querySelector(selector)?.click(), onboardingSelector);
    await page.addLocatorHandler(onboarding, dismissOnboarding);
    const nativeNotice = page.locator('dialog[open].popup:not(:has(.onboarding)):has(.popup-button-ok)').last();
    await page.addLocatorHandler(nativeNotice, () => page.evaluate(() => {
      const dialogs=[...document.querySelectorAll('dialog[open].popup:not(:has(.onboarding))')];
      dialogs.at(-1)?.querySelector('.popup-button-ok')?.click();
    }), {noWaitAfter:true});
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin===origin && url.pathname==='/fixture/director/chat/completions') {
        modelRequests.push({kind:'director',request:route.request().postDataJSON()});
        return route.fulfill({json: completion('<story_scene>'+outline+'</story_scene>')});
      }
      if (url.origin===origin && url.pathname==='/fixture/polisher/chat/completions') {
        modelRequests.push({kind:'polisher',request:route.request().postDataJSON()});
        return route.fulfill({json: completion(JSON.stringify({translations:[polished]}))});
      }
      if (url.origin===origin && url.pathname==='/api/backends/chat-completions/generate') {
        assert.ok(isHost);
        const request=route.request().postDataJSON();
        modelRequests.push({kind:'writer',request});
        const story='<story_scene>'+draft+'</story_scene>';
        const statuses='<user0><status>房主专属</status></user0><user1><status>来宾专属</status></user1>';
        if(!request.stream)return route.fulfill({json:completion(story+statuses)});
        const frames=[{choices:[{delta:{content:story}}]},{choices:[{delta:{content:statuses}}]},
          {choices:[{delta:{},finish_reason:'stop'}]}];
        return route.fulfill({contentType:'text/event-stream',body:frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join('')+'data: [DONE]\n\n'});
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
    }
    await ready();
    await page.waitForLoadState('networkidle');
    const init = () => page.evaluate(async ({isHost, fixtureCard, fixturePreset}) => {
      const c = SillyTavern.getContext();
      const name = isHost ? '房主测试身份' : '来宾测试身份';
      const personaId = 'miemie-test-persona.png';
      const profile = '联机测试人员';
      Object.assign(c.powerUserSettings, {persona_description: profile, experimental_macro_engine: true});
      c.powerUserSettings.personas[personaId] = name;
      c.powerUserSettings.persona_descriptions[personaId] = {description: profile};
      if(!isHost)return true;
      const st = await import('/script.js');
      const createCard = async card => {
        const result = await fetch('/api/characters/create', {method: 'POST', headers: {'X-CSRF-Token': c.getRequestHeaders()['X-CSRF-Token']}, body: card});
        if (!result.ok) throw Error('Failed to create the test card');
        await st.getCharacters();
      };
      if (!c.characters.some(card => card.name === fixtureCard)) {
        const card = new FormData();
        card.set('ch_name', fixtureCard);
        card.set('first_mes', '雨后的旧车站。');
        await createCard(card);
      }
      const index = SillyTavern.getContext().characters.findIndex(card => card.name === fixtureCard);
      await st.selectCharacterById(index);
      document.querySelector('#main_api').value = 'openai';
      document.querySelector('#main_api').dispatchEvent(new Event('change', {bubbles: true}));
      st.setOnlineStatus('Valid');
      const oai = await import('/scripts/openai.js');
      Object.assign(oai.oai_settings, {chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:80/v1', custom_model: 'fixture', stream_openai: false});
      const preset=TavernHelper.getPreset('in_use');
      const first=preset.prompts.find(p=>p.id==='main');
      const history=preset.prompts.find(p=>p.id==='chatHistory');
      const prompt=(id, name,content)=>({id,name,content,enabled:true,role:'system',position:{type:'relative'}});
      const seed=prompt(first.id,'测试规则','{{setvar::story_think_ini::从队员行动推导情节}}');
      const driver=prompt('20f5f445-aba9-42aa-a1f4-927e28384f84','思维链-故事模式','<story_driver_format>{{getvar::story_think_ini}}</story_driver_format>');
      const format=prompt('72ffe882-e589-4382-933e-fd6c30fc77ec','格式','<story_driver>摘要</story_driver>\n<story_scene>正文</story_scene>');
      preset.prompts=[{...first,...seed},driver,format,history].filter(Boolean);
      preset.settings.squash_system_messages=false;
      preset.settings.character_name_prefix='none';
      preset.settings.wrap_user_messages_in_quotes=false;
      delete preset.extensions.tavern_helper;
      await TavernHelper.createPreset(fixturePreset,preset);
      return true;
    }, {isHost, fixtureCard, fixturePreset});
    try{await init();}catch(error){if(!String(error).includes('garbage collected'))throw error;await ready();await init();}
    if(isHost)await page.evaluate(name=>{TavernHelper.loadPreset(name);return true;},fixturePreset);
    const replacedLobby=await page.evaluate(artifacts => {
      window.__lobbyBeforeAcceptanceInstall=window.__miemieMultiplayerLobbyV1;
      const existing=TavernHelper.getScriptTrees({type:'global'});
      const belongsToTest=row=>artifacts.some(artifact=>row.id===artifact.id||row.name===artifact.name)
        ||/^咩咩(?:联机大厅|故事导演|润色与翻译|润色助手) \d/.test(row.name);
      const lobbyChanged=!existing.some(row=>row.id===artifacts[0].id&&row.content===artifacts[0].content);
      const unchanged=artifacts.every(artifact=>existing.some(row=>row.id===artifact.id&&row.content===artifact.content));
      if(!unchanged)TavernHelper.replaceScriptTrees([...existing.filter(row=>!belongsToTest(row)),...artifacts],{type:'global'});
      return lobbyChanged;
    },isHost?[script,director,polisher,probe]:[script,probe]);
    try{await page.waitForFunction(replaced=>!!window.__miemieMultiplayerLobbyV1
      &&(!replaced||window.__miemieMultiplayerLobbyV1!==window.__lobbyBeforeAcceptanceInstall),replacedLobby);}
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
    await open();
    await main.locator('.mm-persona-picker summary').click();
    await main.getByRole('button', {name: isHost ? '房主测试身份' : '来宾测试身份', exact: true}).click();
    await main.locator('[data-detail="network"] summary').click();
    await main.locator('[data-field="network"]').fill(JSON.stringify(network));
    await main.locator('[data-detail="network"] summary').click();
    return {page, main, open, reload, click: action => main.locator('[data-act="' + action + '"]').click()};
  }

  const host = await client(hostOrigin,true);
  const guest = await client(guestOrigin,false);
  await host.page.waitForFunction(()=>window.__meemeStoryPlanner && window.__meemeTranslation01 && window.__syncProbe?.port);
  await guest.page.waitForFunction(()=>!!window.__syncProbe?.port);
  await host.page.evaluate(origin=>{
    const click=selector=>document.querySelector(selector).click();
    const set=(selector,value)=>{
      const field=document.querySelector(selector);
      field.value=value;
      field.dispatchEvent(new Event('input',{bubbles:true}));
    };
    set('[data-sp-base]',origin+'/fixture/director');
    set('[data-sp-model]','Director acceptance');
    click('[data-sp-save]');
    click('[data-sp-toggle]');
    set('#meeme-translation [data-base]',origin+'/fixture/polisher');
    set('#meeme-translation [data-model]','Polisher acceptance');
    click('#meeme-translation [data-save-config]');
    const polisher=document.querySelector('#meeme-translation');
    const template=polisher.querySelector('[data-prompt-id="meeme-builtin-polish"] .mt-prompt-select');
    if(template)template.click();
    else polisher.querySelector('[data-mode]')?.click();
  },hostOrigin);
  assert.equal(await host.page.locator('[data-sp-toggle]').getAttribute('data-on'),'true',
    await host.page.locator('[data-sp-status]').textContent());
  await host.click('entry:create');
  await host.main.locator('[data-field="title"]').fill('脚本同步 V2 验收');
  await host.main.locator('[data-field="password"]').fill(fixturePassword);
  await host.click('host');
  await host.click('open:visibility');
  await host.click('mode:hidden');
  await host.main.getByRole('button',{name:'确认',exact:true}).click();
  const code = await host.main.locator('.mm-invite').inputValue();
  await guest.main.locator('[data-field="invite"]').fill(code);
  await guest.main.locator('[data-field="password"]').fill(fixturePassword);
  await guest.click('join');
  const confirmMap=guest.main.locator('[data-act="map-confirm"]');
  const mapReady=guest.main.getByRole('button',{name:'房间资源',exact:true})
    .or(guest.main.getByText('地图已同步 · 联机对话已打开'));
  const mapError=guest.main.locator('[data-act="map-retry"]');
  async function approveMap(){
    const carrier=guest.main.locator('[data-room-character]');
    if(await carrier.isVisible()&&!await carrier.inputValue())await carrier.selectOption({index:0});
    await confirmMap.click();
    const approval=guest.page.locator('.TH-popup .popup-button-ok:visible').first();
    await Promise.race([approval.waitFor(),mapReady.waitFor({state:'attached'})]);
    if(await approval.isVisible())await approval.click();
    await guest.open();
  }
  await confirmMap.or(mapReady).or(mapError).first().waitFor();
  assert.equal(await mapError.isVisible(),false,await guest.main.innerText());
  if(await confirmMap.isVisible())await approveMap();
  await mapReady.waitFor();
  try{await guest.page.waitForFunction(()=>!!window.__syncProbe?.port?.channelId);}catch(error){
    for(const client of [host,guest]){
      await client.click('open:scripts');
      console.error('V2 lists', (await client.main.innerText()).slice(0,1600));
    }
    throw error;
  }
  const channel=await host.page.evaluate(()=>window.__syncProbe.port.channelId);
  assert.equal(await guest.page.evaluate(()=>window.__syncProbe.port.channelId),channel);
  await host.page.evaluate(()=>{window.__syncProbe.set({phase:'初稿前'});window.__syncProbe.watch();});
  try{
    await guest.page.waitForFunction(()=>window.__syncProbe.received.some(row=>row.key==='status'&&row.data?.phase==='初稿前'));
  }catch(error){
    console.error('V2 received revisions',await guest.page.evaluate(()=>window.__syncProbe?.received));
    for(const client of [host,guest]){
      await client.click('open:scripts');
      console.error('V2 channel status',await client.main.locator('.mm-script-sync').first().innerText());
    }
    throw error;
  }
  console.log('Actual two-browser V2 registration and state delivery passed');
  await guest.click('ready');
  await host.click('start');
  const enter=host.page.getByRole('button',{name:'踏入故事'});
  await Promise.race([enter.waitFor({timeout:25000}),confirmMap.waitFor({timeout:25000})]);
  if(await confirmMap.isVisible()){
    await approveMap();
    await mapReady.waitFor();
    await host.click('start');
  }
  try{await enter.click({timeout:25000});}catch(error){console.error('room before opening',await host.main.innerText(),await guest.main.innerText());throw error;}
  await guest.page.getByRole('button',{name:'踏入故事'}).click();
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
      await round.locator('> summary').click();
    }
  }


  await openRound(host);
  await host.page.evaluate(async shouldStream=>{
    const st=await import('/script.js');
    const toggle=document.querySelector('#stream_toggle');
    toggle.checked=shouldStream;
    toggle.dispatchEvent(new Event('change',{bubbles:true}));
    st.setOnlineStatus('Valid');
  },streamWriter);
  await action(host).locator('[data-field="action"]').fill('房主先调查站台');
  await actionClick(host,'action');
  await openRound(guest);
  await action(guest).locator('[data-field="action"]').fill('来宾观察铁道');
  await actionClick(guest,'action');
  const floor = player=>player.page.evaluate(()=>SillyTavern.getContext().chat.flatMap((m,index)=>
    m.extra?.miemie_lobby_result?[{id:m.extra.miemie_lobby_result,index,text:m.mes,revision:m.extra.miemie_lobby_display_revision}]:[]));
  const waitForText = (player,text)=>player.page.waitForFunction(
    text=>SillyTavern.getContext().chat.some(m=>m.extra?.miemie_lobby_result&&m.mes.includes(text)),text);
  if(process.env.MIEMIE_TEST_LEGACY_DIRECTOR==='1'){
    await action(host).getByText('故事导演未能识别本轮联机请求。行动已保留，房主可关闭故事导演后重试。').waitFor();
    assert.deepEqual(modelRequests,[]);
    await host.page.evaluate(()=>document.querySelector('[data-sp-toggle]').click());
    await actionClick(host,'generate');
    await waitForText(guest,draft);
    assert.deepEqual(modelRequests.map(row=>row.kind),['writer']);
    assert.equal((await floor(guest)).length,1);
    console.log('PASS unsupported Director reported correctly, actions retained and recovered on retry');
  }else{
  try{await waitForText(guest,draft);}catch(error){
    console.error('After generate',modelRequests.map(x=>x.kind),await host.page.locator('[data-sp-status]').textContent(),(await action(host).innerText()).slice(-1200));
    throw error;
  }
  assert.deepEqual(modelRequests.map(x=>x.kind),['director','writer']);
  assert.equal(modelRequests[1].request.stream,streamWriter);
  assert.ok(modelRequests[1].request.messages.some(m=>m.role==='user'&&m.content.includes(outline)));
  const [first]=await floor(guest);
  await guest.page.waitForFunction(text=>window.__syncProbe.received.some(row=>row.key==='scene'&&row.data===text),draft);
  assert.match(first.text,/来宾专属/);
  assert.doesNotMatch(first.text,/房主专属/);
  console.log('PASS director planned before the writer, and the guest received one draft floor');
  await host.page.evaluate(()=>document.querySelector('#meeme-translation [data-translate]').click());
  try{await waitForText(guest,polished);}catch(error){
    console.error('Polisher status',await host.page.locator('#meeme-translation [data-status]').textContent(),await floor(host));
    throw error;
  }
  assert.deepEqual(modelRequests.map(x=>x.kind),['director','writer','polisher']);
  assert.match(JSON.stringify(modelRequests[2].request),new RegExp(draft));
  const second=await floor(guest);
  assert.equal(second.length,1);
  assert.equal(second[0].id,first.id);
  assert.equal(second[0].index,first.index);
  assert.equal(second[0].revision,first.revision+1);
  await guest.page.waitForFunction(text=>window.__syncProbe.received.some(row=>row.key==='scene'&&row.data===text),polished);
  assert.match(second[0].text,/来宾专属/);
  assert.doesNotMatch(second[0].text,/房主专属/);
  console.log('PASS Polisher updated the same floor, preserving the guest-only status');
  await host.page.evaluate(()=>{
    const context=SillyTavern.getContext();
    const index=context.chat.findIndex(m=>m.extra?.miemie_lobby_result);
    context.eventSource.emit(context.eventTypes.MESSAGE_UPDATED,index);
    window.__syncProbe.set({phase:'润色后'});
  });
  await guest.page.waitForFunction(()=>window.__syncProbe.received.some(row=>row.key==='status'&&row.data?.phase==='润色后'));
  assert.deepEqual(await floor(guest),second);
  const scenes=await guest.page.evaluate(()=>window.__syncProbe.received.filter(row=>row.key==='scene'&&row.data).map(row=>row.data));
  assert.deepEqual(scenes,[draft,polished]);
  await guest.reload();
  await guest.click('open:library');
  await guest.main.locator('[data-field="resumePassword"]').fill(fixturePassword);
  await guest.main.locator('[data-act^="resume-room:"]').click();
  await mapReady.waitFor();
  await guest.page.waitForFunction(()=>window.__syncProbe?.received.some(row=>row.key==='status'&&row.data?.phase==='润色后'));
  assert.deepEqual(await floor(guest),second);
  await guest.page.waitForFunction(text=>window.__syncProbe.received.some(row=>row.key==='scene'&&row.data===text),polished);
  const replay=await guest.page.evaluate(()=>Object.fromEntries(window.__syncProbe.received.map(row=>[row.key,row.data])));
  assert.deepEqual(replay,{scene:polished,status:{phase:'润色后'}});
  assert.deepEqual(errors,[]);
  console.log('PASS repeated writes deduplicated, and a rejoined guest recovered the exact latest state');
  }
} finally {
  await browser?.close();
  signalServer?.close();
}
process.exit(0);
