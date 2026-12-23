import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {PeerServer} from 'peer';

// Each version needs two disposable Tavern profiles with Tavern Helper enabled.
// A port base of 20600 means that 1.14.0 runs on port 20614.
const hostBase = Number(process.env.MIEMIE_HOST_PORT_BASE || 20600);
const guestBase = Number(process.env.MIEMIE_GUEST_PORT_BASE || 20700);
assert.notEqual(hostBase, guestBase);
const versions = [14, 15, 16, 17, 18, 19];
const selected = process.argv.slice(2);
const cases = new Set(versions.flatMap(h => versions.map(g => h + '-' + g)));
for (const pair of selected) assert.ok(cases.has(pair), 'Unknown host-guest pair ' + pair);
const metadata = JSON.parse(await readFile('dist/MieMie-Extension-update.json'));
const artifact = JSON.parse(await readFile('dist/' + metadata.asset.name));
const pass = 'miemie-compat-fixture42';
const story = '发布前联机验收的共同正文。';
const plain = process.env.MIEMIE_TEST_PLAIN_STORY === '1';
const status = ['HOST_ONLY_RELEASE_COMPAT', 'GUEST_ONLY_RELEASE_COMPAT'];
const reply = [story, ...status.map((text, i) => '<user' + i + '><status>' + text + '</status></user' + i + '>')].join('\n');
const rerolled='使用房主的流式设置重 Roll。';
const runId = Date.now();
let signaling;
let browser;

async function client(minor, host, tag, network) {
  const origin = 'http://127.0.0.1:' + ((host ? hostBase : guestBase) + minor);
  const page = await browser.newPage({viewport: {width: 1060, height: 910}, reducedMotion: 'reduce'});
  const requests = [];
  if(process.env.MIEMIE_TRACE){
    page.on('pageerror',error=>console.log('Page error',error.message));
    page.on('response',r=>{if(r.status()>=400)console.log(host,r.status(),new URL(r.url()).pathname)});
    page.on('console',msg=>{if(msg.type()==='error')console.log('Browser',msg.text().slice(0,180));});
  }
  page.setDefaultTimeout(40000);
  try {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === '/api/backends/chat-completions/generate') {
        const request=route.request().postDataJSON();
        requests.push(request);
        if (!host) return route.fulfill({status: 400, json: {error: {message: 'Guest unexpectedly generated'}}});
        const response=plain?story:reply;
        const content=requests.length===3?response.replace(story,rerolled):response;
        if(request.stream){
          const chunks=[content.slice(0,12),content.slice(12)].map(text=>({choices:[{index:0,delta:{content:text},finish_reason:null}]}));
          chunks.push({choices:[{index:0,delta:{},finish_reason:'stop'}]});
          const body=chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n';
          return route.fulfill({contentType:'text/event-stream',body});
        }
        return route.fulfill({json: {choices: [{message: {role: 'assistant', content}, finish_reason: 'stop'}]}});
      }
      if (url.origin === origin || url.port === String(network.port) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      return route.abort();
    });
    await page.goto(origin);
    const dialog = 'dialog[open].popup:has(.popup-button-ok)';
    await page.addLocatorHandler(page.locator(dialog).last(), () => page.evaluate(selector =>
      [...document.querySelectorAll(selector)].at(-1)?.querySelector('.popup-button-ok')?.click(), dialog), {noWaitAfter: true});
    const initialized = () => page.waitForFunction(() =>
      window.SillyTavern && window.TavernHelper && SillyTavern.getContext().powerUserSettings?.personas, null, {timeout: 60000});
    await initialized();
    await page.evaluate(async ({host, minor, tag, artifact}) => {
      document.querySelector('dialog[open]:has(.onboarding) .popup-button-ok')?.click();
      const c = SillyTavern.getContext();
      const persona = 'miemie-release-qa.png';
      c.powerUserSettings.personas[persona] = host ? '房主测试身份' : '来宾测试身份';
      c.powerUserSettings.persona_descriptions[persona] = {description: '跨版本联机测试身份'};
      c.powerUserSettings.experimental_macro_engine = minor >= 18;
      if (host) {
        const st = await import('/script.js');
        const name = 'Lobby QA ' + tag;
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', '仅供联机测试');
        form.set('description', 'COMPAT_MATRIX ' + tag);
        const response = await fetch('/api/characters/create', {
          method: 'POST', headers: {'X-CSRF-Token': c.getRequestHeaders()['X-CSRF-Token']}, body: form,
        });
        if (!response.ok) throw Error('Cannot create fixture card ' + response.status);
        await st.getCharacters();
        await st.selectCharacterById(SillyTavern.getContext().characters.findIndex(card => card.name === name));
        document.querySelector('#main_api').value = 'openai';
        document.querySelector('#main_api').dispatchEvent(new Event('change', {bubbles: true}));
        st.setOnlineStatus('Valid');
        const oai = await import('/scripts/openai.js');
        Object.assign(oai.oai_settings, {chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:19895/v1',
          custom_model: 'compat-fixture', stream_openai: false});
      } else if (c.characterId == null && c.characters.length) {
        await c.selectCharacterById(0);
      }
      const scripts = TavernHelper.getScriptTrees({type: 'global'});
      if (!scripts.some(row => row.id === artifact.id && row.content === artifact.content)) {
        await TavernHelper.replaceScriptTrees([...scripts.filter(row => row.id !== artifact.id), artifact], {type: 'global'});
      }
    }, {host, minor, tag, artifact});
    const main = page.locator('.mm-main');
    const action = page.locator('.mm-inline-action');
    const control = name => main.locator('[data-act="' + name + '"]');
    const field = name => main.locator('[data-field="' + name + '"]');
    async function open() {
      await page.waitForFunction(() => !!window.__miemieMultiplayerLobbyV1);
      await page.evaluate(() => window.__miemieMultiplayerLobbyV1.open());
      await control('settings').waitFor();
    }
    await open();
    if(host)await page.evaluate(async name=>{
      const st=await import('/script.js');
      const c=SillyTavern.getContext();
      const index=c.characters.findIndex(card=>card.name===name);
      if(index<0)throw Error('Host fixture card could not be found after script installation');
      if(c.characterId!==index||!(c.getCurrentChatId?.()??c.chatId))await st.selectCharacterById(index);
    }, 'Lobby QA '+tag);
    const options = main.locator('[data-detail="network"] summary');
    await options.click();
    await field('network').fill(JSON.stringify(network));
    await options.click();
    await main.locator('.mm-persona-picker summary').click();
    await control('select-persona:miemie-release-qa.png').click();
    return {page, main, action, control, field, initialized, open, requests};
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function waitForRoom(player) {
  const ready = player.main.getByRole('button', {name: '房间资源', exact: true});
  const confirm = player.control('map-confirm');
  await ready.or(confirm).or(player.control('map-retry')).first().waitFor();
  assert.equal(await player.main.locator('[data-room-character], [data-meta-pill]').count(),0);
  assert.equal(await confirm.count(),0,'Isolated rooms open without resource approval');
  assert.ok(await ready.isVisible(),await player.main.locator('.mm-session-pause').allTextContents().then(xs=>xs.join(' ')));
}

async function verifyFloor(player, seat) {
  await player.page.waitForFunction(story => SillyTavern.getContext().chat.some(row =>
    row.extra?.miemie_lobby_result && row.mes.includes(story)), story);
  const result = await player.page.evaluate(() => SillyTavern.getContext().chat.filter(row => row.extra?.miemie_lobby_result).map(row => row.mes));
  assert.equal(result.length, 1);
  if(plain){
    assert.equal(result[0],story);
    return;
  }
  assert.ok(result[0].includes(status[seat]));
  assert.ok(!result[0].includes(status[1 - seat]));
}

async function pair(h, g, network) {
  const tag = h + '-' + g + '-' + runId;
  let host, guest, stage = 'install';
  try {
    const opened = await Promise.allSettled([client(h, true, tag, network), client(g, false, tag, network)]);
    [host, guest] = opened.map(result => result.value);
    for (const result of opened) if (result.status === 'rejected') throw result.reason;
    stage = 'create and join';
    await host.control('entry:create').click();
    await host.field('title').fill('联机兼容验收 ' + tag);
    await host.field('password').fill(pass);
    await host.control('host').click();
    const invite = await host.main.locator('.mm-invite').inputValue();
    assert.match(invite, /^\d{6}$/);
    await guest.field('invite').fill(invite);
    await guest.field('password').fill(pass);
    await guest.control('join').click();
    await waitForRoom(guest).catch(async error=>{
      for(const player of [host,guest])console.log((await player.main.innerText()).slice(-550));
      throw error;
    });
    assert.ok(await guest.page.evaluate(tag => {
      const c = SillyTavern.getContext();
      const card=c.characters[c.characterId],room=c.chatMetadata.miemie_room_id;
      return !!room && card?.name==='Lobby QA '+tag && card.data?.extensions?.miemie_guest_room?.id===room
        && !card.description && !card.data.extensions.world && !card.data.extensions.tavern_helper && !card.data.extensions.regex_scripts;
    }, tag));
    stage = 'start';
    await guest.control('ready').click();
    await host.control('start').click();
    const enter = p => p.page.getByRole('button', {name: '踏入故事'});
    await enter(host).waitFor();
    assert.equal(await guest.control('map-confirm').count(),0);
    await Promise.all([enter(host).click(), enter(guest).click()]);
    stage = 'generate and distribute';
    await host.page.evaluate(()=>{
      const c=SillyTavern.getContext();
      window.fixtureNativeStarts=0;
      c.eventSource.on(c.eventTypes.GENERATION_STARTED,(type,_options,dry)=>{
        if(type==='normal'&&!dry)window.fixtureNativeStarts++;
      });
    });
    for (const player of [host, guest]) {
      await player.main.waitFor({state: 'hidden'});
      const round = player.action.locator('.mm-inline-round');
      if (!await round.evaluate(node => node.open)) await round.locator('> summary').click();
      await player.action.locator('[data-field="action"]').fill('调查车站');
      await player.action.locator('[data-act="action"]').click();
    }
    await Promise.all([verifyFloor(host, 0), verifyFloor(guest, 1)]);
    assert.equal(host.requests.length, 1);
    assert.equal(host.requests[0].stream,false);
    assert.equal(guest.requests.length, 0);
    assert.equal(await host.page.evaluate(()=>window.fixtureNativeStarts),1);
    stage = 'reload and reconnect';
    await guest.page.reload();
    await guest.initialized();
    await guest.open();
    await guest.control('open:library').click();
    await guest.field('resumePassword').fill(pass);
    await guest.main.locator('[data-act^="resume-room:"]').click();
    await waitForRoom(guest);
    await verifyFloor(guest, 1);
    stage = 'native history after reconnect';
    await guest.control('close').click();
    await host.page.evaluate(()=>{
      const toggle=document.querySelector('#stream_toggle');
      toggle.checked=true;
      toggle.dispatchEvent(new Event('change',{bubbles:true}));
    });
    for(const player of [host,guest]){
      const round=player.action.locator('.mm-inline-round');
      if(!await round.evaluate(node=>node.open))await round.locator('> summary').click();
      await player.action.locator('[data-field="action"]').fill('继续核对车站');
      await player.action.locator('[data-act="action"]').click();
    }
    await guest.page.waitForFunction(()=>SillyTavern.getContext().chat.filter(row=>row.extra?.miemie_lobby_result).length===2);
    assert.equal(host.requests.length,2);
    assert.equal(host.requests[1].stream,true);
    assert.equal(guest.requests.length,0);
    assert.equal(await host.page.evaluate(()=>window.fixtureNativeStarts),2);
    const history=JSON.stringify(host.requests[1].messages);
    if(plain){
      for(const request of host.requests)assert.doesNotMatch(JSON.stringify(request.messages),/状态栏|<\/?status>|裁判记录/);
      assert.ok(host.requests[1].messages.some(m=>m.role==='assistant'&&m.content===story));
    }else{
      const replies=host.requests[1].messages.filter(m=>m.content?.includes(status[1]));
      assert.equal(replies.length,1);
      assert.equal(replies[0].role,'assistant');
      assert.equal(replies[0].content,reply);
      assert.doesNotMatch(history,/裁判记录/);
    }
    assert.doesNotMatch(history,/miemie-lobby-action:|MM[a-f\d]{32}REQUESTX/);
    stage = 'reroll follows host streaming';
    await host.action.locator('[data-act^="reroll:"]').click();
    await host.page.locator('[data-confirm-accept]').click();
    await guest.action.locator('[data-act="vote:yes"]').click();
    for(const [player,seat] of [[host,0],[guest,1]]){
      await player.page.waitForFunction(({rerolled,wanted,privateStatus,plain})=>{
        const floors=SillyTavern.getContext().chat.filter(row=>row.extra?.miemie_lobby_result);
        if(plain)return floors.length===2&&floors[1].mes===rerolled;
        return floors.length===2&&floors[1].mes.includes(rerolled)&&floors[1].mes.includes(wanted)
          &&!floors[1].mes.includes(privateStatus);
      },{rerolled,wanted:status[seat],privateStatus:status[1-seat],plain});
    }
    assert.equal(host.requests.length,3);
    if(plain)assert.doesNotMatch(JSON.stringify(host.requests[2].messages),/状态栏|<\/?status>|裁判记录/);
    assert.equal(host.requests[2].stream,true);
    assert.equal(guest.requests.length,0);
    assert.ok(await host.page.evaluate(async()=>(await import('/scripts/openai.js')).oai_settings.stream_openai));
    console.log('PASS 1.' + h + '.0 -> 1.' + g + '.0');
  } catch (error) {
    console.error('FAIL 1.' + h + '.0 -> 1.' + g + '.0 · ' + stage + ' · ' + error.message);
    process.exitCode = 1;
  } finally {
    await Promise.all([host?.page.close(), guest?.page.close()]);
  }
}

try {
  await new Promise(resolve => PeerServer({host: '127.0.0.1', port: 0, path: '/'}, server => { signaling = server; resolve(); }));
  const network = {host: '127.0.0.1', port: signaling.address().port, path: '/', secure: false, config: {iceServers: []}};
  browser = await chromium.launch();
  // A cyclic batch never shares a Tavern data directory between concurrent pairs.
  for (let offset = 0; offset < versions.length; offset++) {
    const rows = versions.map((h, i) => [h, versions[(i + offset) % versions.length]])
      .filter(([h, g]) => !selected.length || selected.includes(h + '-' + g));
    for (let i = 0; i < rows.length; i += 3) {
      await Promise.all(rows.slice(i, i + 3).map(([h, g]) => pair(h, g, network)));
    }
  }
} finally {
  await browser?.close();
  signaling?.close();
}

process.exit(process.exitCode??0);
