import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {chromium, webkit} from 'playwright';
import {PeerServer} from 'peer';

const engine = process.env.MIEMIE_UI_BROWSER === 'webkit' ? webkit : chromium;
const bundle = await readFile('dist/lobby.js');
const server = createServer((req,res)=>{
  const script = req.url === '/lobby.js';
  res.setHeader('Content-Type',script?'text/javascript':'text/html');
  res.end(script ? bundle : `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <body style="margin:0;background:#091923;min-height:100dvh">
    <div style="position:fixed;bottom:0;left:12px;right:12px"><div id="send_form"><textarea id="send_textarea"></textarea></div></div>
    </body></html>`);
});
let signaling, browser;
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await new Promise(resolve=>PeerServer({host:'127.0.0.1',port:0,path:'/'},listener=>{
    signaling = listener;
    resolve();
  }));
  const base = 'http://127.0.0.1:'+server.address().port;
  const network = {host:'127.0.0.1',port:signaling.address().port,path:'/',secure:false,config:{iceServers:[]}};
  const errors = [];
  browser = await engine.launch();
  async function player(name,viewport) {
    const page = await browser.newPage({viewport,reducedMotion:'reduce'});
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(name=>{
      if(window.top!==window||location.protocol!=='http:')return;
      window.gameAudioHits=[];
      const audio=window.AudioContext??window.webkitAudioContext;
      if(audio) {
        const createBuffer=audio.prototype.createBuffer;
        audio.prototype.createBuffer=function(channels,length,rate) {
          window.gameAudioHits.push(Math.round(length*1000/rate));
          return createBuffer.call(this,channels,length,rate);
        };
      }
      const avatar='fixture.png';
      let chat='独立测试对话';
      const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'游戏测试',extensions:{}}};
      const chats=JSON.parse(localStorage.getItem('fixture-chats')??'{}');
      const context = {
        name1:name, characterId:0, getCurrentChatId:()=>chat, chat:[],
        characters:[{avatar,name:card.data.name,data:card.data}],
        getCharacters:async()=>{}, selectCharacterById:async i=>{context.characterId=i;},
        getRequestHeaders:()=>({'Content-Type':'application/json'}),
        openCharacterChat:async id=>{
          chat=id;
          const [header,...messages]=chats[id]??[];
          context.chat=structuredClone(messages);
          context.chatMetadata=structuredClone(header?.chat_metadata??{});
        },
        eventTypes:{CHAT_COMPLETION_SETTINGS_READY:'prompt'},
        macros:{engine:{addPreProcessor(){},removePreProcessor(){}}},
        powerUserSettings:{experimental_macro_engine:true,personas:{test:name},persona_descriptions:{test:{description:'棋手'}}},
      };
      window.SillyTavern = {getContext:()=>context};
      window.TavernHelper = {generate:async()=>'',getCharWorldbookNames:()=>({primary:null,additional:[]}),
        getChatWorldbookName:()=>null,getWorldbookNames:()=>[],getScriptTrees:()=>[],
      };
      const nativeFetch=window.fetch.bind(window);
      const image=document.createElement('canvas');
      image.width=image.height=4;
      image.getContext('2d').fillRect(0,0,4,4);
      window.fetch=async(url,options)=>{
        if(String(url).startsWith('/thumbnail?'))return nativeFetch(image.toDataURL());
        if(new URL(url,location.href).pathname==='/api/characters/export')return Response.json(card);
        if(url==='/api/characters/import'){
          const avatar=options.body.get('preserved_name');
          const raw=JSON.parse(await options.body.get('avatar').text());
          const character={...raw,avatar,name:raw.data.name};
          context.characters.push(character);
          return Response.json({file_name:avatar,character});
        }
        if(url==='/api/characters/edit-avatar')return Response.json({ok:true});
        if(url==='/api/characters/chats')return Response.json(Object.keys(chats).map(file_id=>({file_id})));
        if(url==='/api/chats/get')return Response.json(chats[JSON.parse(options.body).file_name]??[]);
        if(url==='/api/chats/save'){
          const {file_name,chat}=JSON.parse(options.body);
          chats[file_name]=chat;
          localStorage.setItem('fixture-chats',JSON.stringify(chats));
          return Response.json({result:'ok'});
        }
        return nativeFetch(url,options);
      };
    },name);
    const main = page.locator('.mm-main');
    const control = name=>main.locator(`[data-act="${name}"]`);
    const field = name=>main.locator(`[data-field="${name}"]`);
    const games = page.getByRole('dialog',{name:'游戏室',exact:true});
    const game = name=>games.locator(`[data-game-act="${name}"]`);
    const cell = square=>games.locator(`[data-cell="${square}"]`);
    async function openLobby() {
      if(!await main.isVisible()) await page.locator('[data-lobby-main]').click();
      await control('settings').waitFor();
    }
    async function openGames() {
      if(await main.isVisible()){
        await control('close').click();
        await main.waitFor({state:'hidden'});
      }
      await page.locator('.mm-inline-action [data-act="open:games"]').press('Enter');
      await games.waitFor();
    }
    async function boot() {
      await page.addScriptTag({url:base+'/lobby.js'});
      await page.locator('[data-lobby-main]').click();
      await main.locator('[data-surface-state="open"]').or(main.locator('[data-act="settings"]')).waitFor();
    }
    await page.goto(base);
    await boot();
    await main.locator('[data-detail="network"] summary').click();
    await field('network').fill(JSON.stringify(network));
    await main.locator('[data-detail="network"] summary').click();
    return {page,main,control,field,games,game,cell,boot,openLobby,openGames};
  }
  const [host, guest, viewer] = await Promise.all([
    player('松风',{width:1120,height:990}), player('弈秋',{width:390,height:844}), player('石泉',{width:1024,height:900}),
  ]);
  await host.control('entry:create').click();
  await host.control('host').click();
  const invite = await host.main.locator('.mm-invite').inputValue().catch(async error=>{
    throw Error(await host.main.innerText(),{cause:error});
  });
  assert.equal(await host.control('open:games').count(),0);
  async function joinRoom(player) {
    await player.openLobby();
    const advanced=player.main.locator('[data-detail="network"] summary');
    await advanced.click();
    await player.field('network').fill(JSON.stringify(network));
    await advanced.click();
    await player.field('invite').fill(invite);
    await player.control('join').click();
    try{await player.main.locator('.mm-seat.mine').waitFor();}
    catch(error){throw Error(await player.main.innerText(),{cause:error});}
    const approve=player.control('map-confirm'),ready=player.main.getByRole('button',{name:'房间资源',exact:true});
    await approve.or(ready).first().waitFor();
    assert.equal(await player.main.locator('[data-room-character]').count(),0);
    assert.equal(await approve.count(),0);
    await ready.waitFor();
    await player.openGames();
  }
  async function resumeRoom(player){
    await player.control('open:library').click();
    await player.main.locator('[data-act^="resume-room:"]').click();
  }
  async function leaveRoom(player,name) {
    await player.game('hide').click();
    await player.games.waitFor({state:'hidden'});
    await player.openLobby();
    await player.control('leave').click();
    await player.page.locator('[data-confirm-accept]').click();
    await player.control('join').waitFor();
    await host.games.locator('.mm-gm-queue, .mm-xq-seat strong').filter({hasText:name}).waitFor({state:'hidden'});
  }
  await host.openGames();
  if(process.env.MIEMIE_TEST_CARD_AUDIO==='1'){
    const {checkCardDeskAudio}=await import('./card-desk-audio.mjs');
    await checkCardDeskAudio(host,guest,viewer,joinRoom);
    assert.deepEqual(errors,[]);
    console.log('PASS '+engine.name()+' card audio and effects');
    return;
  }
  if(process.env.MIEMIE_TEST_BLACKJACK_VIEWS==='1'){
    await joinRoom(guest);
    await joinRoom(viewer);
    await host.game('choose:blackjack').click();
    await host.game('open').click();
    const players=[host,guest,viewer];
    for(const player of players)await player.game('ready').click();
    await host.page.evaluate(()=>{
      // Leave the deck in order, then give seat 0 the highest dealer die.
      const rolls=[...Array.from({length:53},(_,i)=>53-i),5,2,1];
      const original=crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues=buffer=>{
        if(buffer instanceof Uint32Array&&buffer.length===1&&rolls.length){
          buffer[0]=rolls.shift();
          if(!rolls.length)crypto.getRandomValues=original;
          return buffer;
        }
        return original(buffer);
      };
    });
    const faces=locator=>locator.locator('[data-face]').evaluateAll(cards=>cards.map(card=>Number(card.dataset.face)));
    await host.game('start').click();
    const own=host.games.getByRole('group',{name:'你的庄家手牌'});
    await own.waitFor();
    assert.deepEqual(await faces(own),[2,5]);
    assert.equal(await host.games.locator('.poker-field .card-strip').count(),0);
    assert.equal(await host.games.locator('.dealer-peek .back').count(),4);
    await guest.games.locator('.poker-field .back').waitFor();
    assert.equal(await guest.games.locator('.dealer-peek').count(),0);
    assert.deepEqual(await faces(guest.games.locator('.poker-field')),[2]);
    assert.deepEqual(await faces(guest.games.locator('.hand-area')),[0,3]);
    await guest.games.getByRole('button',{name:'要牌',exact:true}).click();
    const publicHand=host.games.locator('.seat[data-seat="1"] .dealer-peek');
    await publicHand.locator('[data-face="6"]').waitFor();
    assert.deepEqual(await faces(publicHand),[6]);
    assert.equal(await publicHand.locator('.back').count(),2);
    assert.equal(await viewer.games.locator('.dealer-peek').count(),0);
    await mkdir('test-results/game-room',{recursive:true});
    await host.games.screenshot({path:`test-results/game-room/blackjack-dealer-${engine.name()}.png`});
    await guest.games.screenshot({path:`test-results/game-room/blackjack-guest-${engine.name()}.png`});
    for(const player of [guest,viewer])await player.games.getByRole('button',{name:'停牌',exact:true}).click();
    await guest.games.getByRole('region',{name:'结算',exact:true}).waitFor();
    assert.deepEqual(await faces(guest.games.getByRole('group',{name:'你的手牌',exact:true})),[0,3,6]);
    assert.deepEqual(errors,[]);
    console.log('PASS '+engine.name()+' 21 点实战庄家与闲家视角、补牌公开、底牌保密、自动结算');
    return;
  }
  if(process.env.MIEMIE_TEST_POKER_STEPPER==='1'){
    await joinRoom(guest);
    await host.game('choose:holdem').click();
    await host.game('open').click();
    await host.game('ready').click();
    await guest.game('ready').click();
    assert.equal(await host.game('start').isDisabled(),true);
    await joinRoom(viewer);
    await viewer.game('ready').click();
    await host.game('start').click();
    const group=host.games.getByRole('group',{name:'德州扑克操作'});
    const amount=group.locator('output');
    const more=group.getByRole('button',{name:'增加一筹码'});
    const less=group.getByRole('button',{name:'减少一筹码'});
    await more.waitFor();
    assert.equal(await group.locator('input').count(),0);
    const min=Number(await amount.textContent());
    assert.ok(min>0);
    assert.equal(await less.isDisabled(),true);
    await more.click();
    assert.equal(Number(await amount.textContent()),min+1);
    await less.click();
    assert.equal(Number(await amount.textContent()),min);
    await more.click();await more.click();
    await group.getByRole('button',{name:'加注',exact:true}).click();
    for(const [player,due] of [[guest,min+1],[viewer,min]]){
      await player.games.getByText('需跟注 '+due,{exact:true}).waitFor();
      await player.games.getByRole('button',{name:'跟注',exact:true}).click();
    }
    await host.games.getByText(/翻牌 · 公共牌/).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS '+engine.name()+' 德州加减、最低值和联机加注');
    return;
  }
  if(process.env.MIEMIE_TEST_FAST_SEQUENCE==='1'){
    await joinRoom(guest);
    await joinRoom(viewer);
    await host.game('choose:fast').click();
    await host.game('open').click();
    for(const player of [host,guest,viewer])await player.game('ready').click();
    await host.page.evaluate(()=>{
      const target=[0,1,3,5,2,7,8,9,10,13,14,15,16,17,18,19];
      const deck=Array.from({length:54},(_,i)=>i);
      target.push(...deck.filter(card=>!target.includes(card)));
      const choices=[];
      for(let i=53;i>0;i--){
        const j=deck.indexOf(target[i]);choices.push(j);[deck[i],deck[j]]=[deck[j],deck[i]];
      }
      const original=crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues=buffer=>{
        if(buffer instanceof Uint32Array&&buffer.length===1&&choices.length){buffer[0]=choices.shift();return buffer;}
        return original(buffer);
      };
    });
    await host.game('start').click();
    await host.games.locator('.hand button[data-card]').nth(5).waitFor();
    assert.equal(await host.games.locator('.hand button[data-card]').count(),6);
    assert.equal(await guest.games.locator('.hand button[data-card]').count(),5);
    const pick=(player,id)=>player.games.locator('.hand button[data-card="'+id+'"]').press('Enter');
    const submit=player=>player.games.getByRole('button',{name:'出牌',exact:true}).click();
    await pick(host,0);await submit(host);
    await pick(guest,2);await submit(guest);
    await guest.games.getByText('请接同型下一点、同型的 2 或更大的炸弹',{exact:true}).waitFor();
    await guest.games.getByRole('button',{name:'提示',exact:true}).click();
    assert.equal(await guest.games.locator('.hand button[data-card="1"]').getAttribute('aria-pressed'),'true');
    await submit(guest);
    await viewer.games.locator('.trick [aria-label="黑桃4"]').waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS '+engine.name()+' 跑得快三端首摸、跳点拦截与提示同步');
    return;
  }
  const shots = 'test-results/game-room';
  await mkdir(shots,{recursive:true});
  async function captureTable(game, count) {
    if(process.env.MIEMIE_VISUAL_REVIEW!=='1') return;
    for(const [layout,player] of [['wide',host],['portrait',guest]]){
      const dialog=player.page.locator(`.mm-game-dialog[data-game="${game}"][data-table-phase="playing"]`);
      await dialog.waitFor();
      const stage=dialog.locator('.mm-xq-table,.mm-card-table,.mahjong');
      const geometry=await stage.evaluate((stage)=>{
        const scroll=(stage.getRootNode().host??stage).closest('.mm-gm-body');
        scroll.scrollTop=0;
        const visible=scroll.getBoundingClientRect();
        const seats=[...stage.querySelectorAll('[data-table-seat], .player[data-seat]')].map(node=>{
          const rect=node.getBoundingClientRect();
          return {side:node.dataset.tableSide??node.classList[1],mine:node.hasAttribute('data-mine')||!!node.querySelector('.player-name small'),name:node.querySelector('strong,.player-name').textContent,
            clipped:rect.top<visible.top-1||rect.bottom>visible.bottom+1||rect.x<visible.x-1||rect.right>visible.right+1};
        });
        return {seats,overflow:stage.scrollWidth-stage.clientWidth};
      });
      assert.equal(geometry.seats.length,count,`${game} ${layout} seats`);
      assert.equal(geometry.seats.some(seat=>seat.clipped||!seat.name),false,`${game} ${layout} visible seats: ${JSON.stringify(geometry)}`);
      assert.equal(new Set(geometry.seats.map(seat=>seat.side)).size,count);
      assert.equal(geometry.seats.find(seat=>seat.mine)?.side,'south');
      assert.ok(geometry.overflow<=2,`${game} ${layout} table overflows by ${geometry.overflow}px`);
      await dialog.screenshot({path:`${shots}/review-${game}-${layout}-${engine.name()}.png`});
    }
  }
  await host.games.screenshot({path:`${shots}/catalog-${engine.name()}.png`});
  const gameHeight=player=>player.games.evaluate(dialog=>dialog.offsetHeight);
  const desktopHeight=await gameHeight(host);
  await host.page.evaluate(()=>{
    window.gameArrowLeaks=0;
    for(const type of ['keydown','keyup']) document.addEventListener(type,event=>{
      if(['ArrowLeft','ArrowRight'].includes(event.key)) window.gameArrowLeaks++;
    });
  });
  await host.page.keyboard.press('ArrowLeft');
  assert.equal(await host.page.evaluate(()=>window.gameArrowLeaks),0);
  assert.equal(await host.game('choose:sichuan').count(),1);
  assert.equal(await host.game('choose:riichi').count(),1);
  await host.game('choose:holdem').click();
  assert.equal(await gameHeight(host),desktopHeight);

  const chatOrb=host.page.locator('[data-lobby-tool="chat"]');
  const chat=host.page.locator('.mm-chat-window');
  await host.page.setViewportSize({width:390,height:640});
  const mobileHeight=await gameHeight(host);
  await host.game('choose:xiangqi').click();
  assert.equal(await gameHeight(host),mobileHeight);
  const scrollGeometry=await host.games.locator('.mm-gm-body').evaluate(body=>{
    const footer=body.parentElement.querySelector('footer'), before=footer.getBoundingClientRect().top;
    body.scrollTop=body.scrollHeight;
    return {scroll:body.scrollTop,footerStable:footer.getBoundingClientRect().top===before};
  });
  assert.ok(scrollGeometry.scroll>0&&scrollGeometry.footerStable);
  await host.page.setViewportSize({width:1120,height:990});
  assert.equal(await gameHeight(host),desktopHeight);
  assert.equal(await host.game('arena').count(),0);
  assert.equal(await host.games.locator('[data-game-act^="size:"]').count(),0);
  await host.game('open').click();
  assert.equal(await gameHeight(host),desktopHeight);
  assert.equal(await host.game('start').isDisabled(),true);
  assert.match(await host.games.locator('.mm-gm-status').innerText(),/还差 1 位/);
  assert.equal(await host.game('arena').isDisabled(),true);
  await host.game('ready').click();
  assert.equal(await host.game('start').isDisabled(),true);
  await host.game('sound').click();
  assert.match(await host.game('sound').innerText(),/已关闭/);

  await joinRoom(guest);
  assert.equal(await host.game('arena').isDisabled(),true);
  await joinRoom(viewer);
  await viewer.games.getByText('观战',{exact:true}).waitFor();
  await host.game('table-menu').click();
  await host.game('arena').click();
  await host.games.getByText('中国象棋 · 擂台',{exact:true}).waitFor();
  assert.equal(await viewer.game('arena').count(),0);
  await guest.game('ready').click();
  await host.game('start').click();
  await viewer.games.locator('.mm-xq-board').waitFor();
  assert.equal(await guest.games.locator('.mm-xq-board').getAttribute('class'),'mm-xq-board is-flipped');
  assert.equal(await viewer.games.locator('.mm-xq-piece').count(),32);
  await viewer.cell(54).click();
  assert.equal(await viewer.games.locator('.mm-xq-cell.target').count(),0);
  await host.games.getByText('擂台等候 · 石泉').waitFor();

  await chatOrb.click();
  await chat.locator('[data-chat-expand]').click();
  await chat.locator('[data-field="chat"]').fill('在游戏室中发出的测试消息');
  await chat.getByRole('button',{name:'发送'}).click();
  await chat.getByText('在游戏室中发出的测试消息',{exact:true}).waitFor();
  await guest.page.locator('[data-lobby-tool=chat] .mm-orb-badge').filter({hasText:/^1$/}).waitFor();
  assert.ok(await host.games.locator('.mm-xq-board').isVisible());
  await host.page.screenshot({path:`${shots}/game-chat-${engine.name()}.png`});
  await chat.locator('[data-chat-collapse]').click();
  await chat.locator('[data-tool-back]').click();
  await chat.waitFor({state:'hidden'});

  await host.cell(54).click();
  assert.equal(await host.cell(45).evaluate(node=>node.classList.contains('target')),true);
  await host.page.keyboard.press('ArrowRight');
  assert.equal(await host.cell(55).evaluate(node=>node===document.activeElement),true);
  await host.page.keyboard.press('ArrowLeft');
  assert.equal(await host.page.evaluate(()=>window.gameArrowLeaks),0);
  await host.page.keyboard.press('ArrowUp');
  assert.equal(await host.cell(45).evaluate(node=>node===document.activeElement),true);
  await host.page.keyboard.press('Enter');
  await guest.cell(45).getByText('兵').waitFor();
  await viewer.cell(45).getByText('兵').waitFor();
  assert.deepEqual(await host.page.evaluate(()=>window.gameAudioHits),[]);
  await guest.page.bringToFront();
  await guest.page.evaluate(()=>window.gameAudioHits.length=0);
  await guest.games.screenshot({path:`${shots}/mobile-${engine.name()}.png`});
  await guest.cell(27).click();
  await guest.cell(36).click();
  await host.cell(36).getByText('卒').waitFor();
  await guest.page.waitForFunction(()=>window.gameAudioHits.includes(25));
  await host.cell(45).click();
  await host.cell(36).click();
  await viewer.cell(36).getByText('兵').waitFor();
  await Promise.all([host,guest,viewer].map(player=>player.games.locator('[data-table-seat="0"] [data-captured-piece="bp"]').waitFor()));
  await host.game('table-menu').click();
  await host.game('resign').click();
  await host.page.locator('[data-confirm-cancel]').waitFor();
  assert.equal(await host.page.locator('.mm-confirmation [data-lobby-tool=chat]').count(),1);
  await chatOrb.click();
  await chat.locator('[data-chat-expand]').click();
  await chat.locator('[data-field="chat"]').fill('弹窗期间保留的聊天草稿');
  await chat.locator('[data-chat-collapse]').click();
  await chat.locator('[data-tool-back]').click();
  await chat.waitFor({state:'hidden'});
  await host.page.keyboard.press('ArrowRight');
  assert.equal(await host.page.evaluate(()=>window.gameArrowLeaks),0);
  await host.page.locator('[data-confirm-cancel]').click();
  await captureTable('xiangqi',2);
  await host.games.screenshot({path:`${shots}/table-${engine.name()}.png`});

  // A new guest page resumes through the production saved-room entry.
  await guest.page.reload();
  await guest.boot();
  await host.games.getByText(/等待 弈秋 重连/).waitFor();
  await resumeRoom(guest);
  await guest.openGames();
  await guest.cell(36).getByText('兵').waitFor();
  await guest.games.locator('[data-table-seat="0"] [data-captured-piece="bp"]').waitFor();
  await guest.games.getByText('轮到你走棋',{exact:true}).waitFor();

  // Reload peers in a defined order so the fixture exercises restored credentials, not an ICE race.
  for(const player of [guest,viewer]) await player.page.goto('about:blank');
  await host.page.reload();
  await host.boot();
  await resumeRoom(host);
  await host.openGames();
  await host.cell(36).getByText('兵').waitFor();
  assert.match(await host.game('sound').innerText(),/已关闭/);
  for(const player of [guest,viewer]) {
    await player.page.goto(base);
    await player.boot();
    await resumeRoom(player);
    await player.openGames();
    await player.cell(36).getByText('兵').waitFor();
  }
  try {
    await guest.games.getByText('轮到你走棋',{exact:true}).waitFor({timeout:35000});
    await host.games.getByText('擂台等候 · 石泉',{exact:true}).waitFor({timeout:35000});
  } catch (error) {
    for (const player of [host,guest,viewer]) {
      console.error(await player.games.locator('.mm-gm-status').textContent(), await player.main.locator('.mm-notice').allTextContents());
    }
    throw error;
  }
  await guest.game('table-menu').click();
  await guest.game('resign').click();
  await guest.page.locator('[data-confirm-accept]').click();
  await viewer.games.getByText('石泉 接替 弈秋',{exact:false}).waitFor();
  await viewer.game('replay').waitFor();
  assert.equal(await viewer.game('replay').isEnabled(),true);
  await guest.games.locator('.mm-xq-seat.black strong').getByText('石泉',{exact:true}).waitFor();
  assert.equal(await host.game('start').count(),0);

  // Closing an open chess table does not close the room.
  await host.game('hide').click();
  await host.games.waitFor({state:'hidden'});
  assert.ok(await host.main.isHidden());
  await host.openGames();
  await host.games.getByText('松风 获胜').waitFor();
  await host.game('leave-result').click();
  await viewer.games.getByText('等待房主开桌，开桌后自动安排座位。').waitFor();

  if (process.env.MIEMIE_TEST_CARD_TABLES==='1') {
    const fourth = await player('白榆',{width:1100,height:920});
    const players = [host,guest,viewer,fourth];
    await leaveRoom(viewer,'石泉');
    for(const [kind,count,label] of [['sevens',3,'憋七'],['landlord',3,'斗地主'],['fast',4,'跑得快']]) {
      await host.game('choose:'+kind).click();
      if(kind==='landlord')await joinRoom(fourth);
      await host.games.getByText(new RegExp('^'+count+' 人桌')).waitFor();
      await host.game('open').click();
      assert.equal(await host.games.locator('[data-table-seat]').count(),count);
      assert.equal(await host.game('start').isDisabled(),true);
      if(kind==='sevens'){
        await joinRoom(viewer);
        await host.games.locator('[data-table-seat="2"]').getByText('石泉',{exact:true}).waitFor();
        await leaveRoom(viewer,'石泉');
        await host.games.locator('[data-table-seat="2"]').waitFor({state:'hidden'});
      }
      if(kind==='landlord'){
        await fourth.games.getByText('观战',{exact:true}).waitFor();
        assert.equal(await host.game('arena').isEnabled(),true);
      }
      for(const player of players.slice(0,count)) {
        await player.game('ready').click();
      }
      await host.game('start').click();
      const felt = host.games.locator('[data-card-game="'+kind+'"]');
      await felt.waitFor();
      const spectator = players[count];
      if(kind==='sevens'){
        await joinRoom(viewer);
        await viewer.games.getByText(/下一局入座/).waitFor();
        assert.equal(await host.game('arena').count(),0);
      }
      if(spectator) {
        await spectator.games.locator('[data-card-game="'+kind+'"]').waitFor();
        assert.equal(await spectator.games.locator('.mm-card-hand').count(),0);
        assert.equal(await spectator.game('cards').count(),0);
      }
      const landlordHand = host.games.locator('.mm-card-hand .mm-card-face');
      if(kind==='landlord') {
        assert.equal(await landlordHand.count(),17);
        assert.equal(await viewer.games.locator('.mm-round-bottom .mm-card-face').count(),0);
        await host.game('bid:3').click();
        await host.games.locator('.mm-card-hand .mm-card-face').nth(19).waitFor();
        await viewer.games.locator('.mm-round-bottom .mm-card-face').nth(2).waitFor();
        await host.games.screenshot({path:`${shots}/landlord-${engine.name()}.png`});
      } else if(kind==='fast') {
        assert.equal(await landlordHand.count(),5);
        assert.equal(await guest.games.locator('.mm-card-hand .mm-card-face').count(),5);
        await felt.getByText('牌堆 · 34 张',{exact:true}).waitFor();
        await host.game('hint').click();
        await host.game('cards').click();
        for(const opponent of players.slice(1,count)) {
          await opponent.games.locator('[data-your-turn]').waitFor();
          await opponent.game('pass').click();
        }
        await host.games.locator('[data-your-turn]').waitFor();
        for(const [seat,player] of players.slice(0,count).entries()) {
          await player.games.getByText('牌堆 · 30 张',{exact:true}).waitFor();
          assert.equal(await player.games.locator('.mm-card-hand .mm-card-face').count(),seat===0?5:6);
        }
      } else {
        await guest.games.screenshot({path:`${shots}/${kind}-mobile-${engine.name()}.png`});
      }
      await captureTable(kind,count);
      if(kind==='sevens') {
        const initialHand = await guest.games.locator('.mm-card-hand .mm-card-face').evaluateAll(cards=>cards.map(card=>card.getAttribute('aria-label')?.split('，')[0]));
        await guest.page.reload();
        await guest.boot();
        await resumeRoom(guest);
        await guest.openGames();
        await guest.games.locator('.mm-card-hand').waitFor();
        assert.deepEqual(await guest.games.locator('.mm-card-hand .mm-card-face').evaluateAll(cards=>cards.map(card=>card.getAttribute('aria-label')?.split('，')[0])),initialHand);
      }
      const settled = host.games.locator('.mm-xq-result');
      for(let step=0;step<200&&!await settled.isVisible();step++) {
        const actor = await host.games.locator('[data-table-seat][data-moving]').getAttribute('data-table-seat');
        const page = players[Number(actor)];
        await page.games.locator('[data-your-turn]').waitFor();
        const ply = await felt.getAttribute('data-card-ply');
        if (await page.game('hint').isEnabled()) {
          await page.game('hint').click();
          await page.game('cards').click();
        } else {
          await page.game('pass').click();
        }
        await host.page.waitForFunction(({kind,ply})=>
          document.querySelector('[data-card-game="'+kind+'"]')?.getAttribute('data-card-ply')!==ply,{kind,ply});
      }
      await settled.getByText('牌局结算').waitFor();
      assert.equal(await settled.locator('li').count(),count);
      for(const player of kind==='sevens'?players.slice(0,3):players) {
        await player.games.locator('.mm-xq-result').waitFor();
        assert.equal(await player.games.locator('.mm-card-hand').count(),0);
      }
      console.log(`PASS ${engine.name()} full ${label} table with ${count} players`);
      await host.game('close').click();
      await guest.games.getByText('等待房主开桌，开桌后自动安排座位。').waitFor();
    }
    await leaveRoom(fourth,'白榆');
  }

  if (process.env.MIEMIE_TEST_CHIP_TABLES==='1') {
    await leaveRoom(viewer,'石泉');
    await host.game('choose:holdem').click();
    await host.games.getByText('2 人桌',{exact:true}).waitFor();
    await host.game('open').click();
    for(const player of [host,guest]) {
      await player.game('ready').click();
    }
    await host.game('start').click();
    await joinRoom(viewer);
    await viewer.games.getByText(/下一局入座/).waitFor();
    const field=host.games.locator('[data-raise-target]');
    await field.fill('3');
    await host.game('move:raise').click();
    await host.games.getByText('请填写范围内的整筹码数').waitFor();
    await field.fill('7');
    await host.games.screenshot({path:`${shots}/holdem-${engine.name()}.png`});
    await host.game('move:raise').click();
    await guest.game('move:call').click();
    await host.games.locator('[data-card-game="holdem"] [aria-label="公共牌"] .mm-card-face').nth(2).waitFor();
    await captureTable('holdem',2);
    assert.equal(await viewer.games.locator('.mm-chip-hand').count(),0);
    const hole=await guest.games.locator('.mm-chip-hand .mm-card-face').evaluateAll(cards=>cards.map(card=>card.getAttribute('aria-label')));
    await guest.page.reload();
    await guest.boot();
    await resumeRoom(guest);
    await guest.openGames();
    await guest.game('move:check').waitFor();
    assert.deepEqual(await guest.games.locator('.mm-chip-hand .mm-card-face').evaluateAll(cards=>cards.map(card=>card.getAttribute('aria-label'))),hole);
    await guest.game('move:check').click();
    await host.game('move:all-in').click();
    await guest.game('move:call').click();
    await viewer.games.getByText('摊牌结算').waitFor();
    assert.equal(await viewer.games.locator('.mm-chip-reveal .mm-card-face').count(),4);
    assert.equal(await host.games.locator('[aria-label="公共牌"] .mm-card-face').count(),5);
    await host.game('close').click();
    console.log(`PASS ${engine.name()} 德州扑克 raise, call, reload, all-in, showdown and spectator projection`);

    const players=[host,guest,viewer];
    await host.game('choose:blackjack').click();
    await host.game('open').click();
    for(const player of players) {
      await player.game('ready').click();
    }
    await host.game('start').click();
    const felt=host.games.locator('[data-card-game="blackjack"]');
    await felt.waitFor();
    await host.games.getByText('首局掷骰',{exact:true}).click();
    assert.ok(await host.games.locator('.mm-dice-round b').count()>=3);
    const settled=host.games.locator('.mm-xq-result');
    const moving=host.games.locator('[data-table-seat][data-moving]');
    const move=async player=> {
      if(await player.games.getByText('庄家杰克 · 可挑战五小龙').isVisible()) await player.game('move:concede').click();
      else {
        await player.game('move:stand').waitFor();
        assert.equal(await player.games.locator('[aria-label="庄家暗牌"]').count(),1);
        await player.game('move:stand').click();
      }
    };
    let tookAction=false;
    for(let round=0;round<3&&!tookAction;round++) {
      for(let action=0;action<10&&!await settled.isVisible();action++) {
        const turn=Number(await moving.getAttribute('data-table-seat'));
        const active=players[turn];
        await active.games.locator('[data-your-turn]').waitFor();
        if(!tookAction) {
          await active.page.setViewportSize({width:390,height:844});
          await active.games.screenshot({path:`${shots}/blackjack-mobile-${engine.name()}.png`});
        }
        tookAction=true;
        const ply=await felt.getAttribute('data-card-ply');
        await move(active);
        await host.page.waitForFunction(ply=>document.querySelector('[data-card-game="blackjack"]')?.getAttribute('data-card-ply')!==ply,ply);
      }
      await settled.getByText('逐手结算',{exact:true}).waitFor();
      assert.equal(await settled.locator('[aria-label="本局积分"] li').count(),3);
      assert.equal(await host.games.locator('[aria-label="庄家暗牌"]').count(),0);
      if(!tookAction&&round<2) {
        for(const player of players) await player.game('ready').click();
        await host.game('start').click();
      }
    }
    assert.equal(tookAction,true,'at least one live 21-point hand');
    const heir=await host.games.locator('.mm-bj-next b').innerText();
    for(const player of players) await player.game('ready').click();
    await host.game('start').click();
    await host.games.locator('.mm-chip-header').getByText('庄家 · '+heir).waitFor();
    assert.equal(await host.games.locator('.mm-dealer-dice').count(),0);
    if(!await settled.isVisible()) {
      for(let action=0;action<10&&!await settled.isVisible();action++) {
        const active=players[Number(await moving.getAttribute('data-table-seat'))];
        const ply=await felt.getAttribute('data-card-ply');
        await move(active);
        await host.page.waitForFunction(ply=>document.querySelector('[data-card-game="blackjack"]')?.getAttribute('data-card-ply')!==ply,ply);
      }
    }
    await host.game('close').click();
    console.log(`PASS ${engine.name()} 21 点 dice, private hands, settlement and sticky dealer`);

    await host.game('open').click();
    for(const player of players) {
      await player.game('ready').click();
    }
    await host.page.evaluate(()=>{
      const c=(rank,suit=0)=>suit*13+(rank===2?12:rank-3);
      const first=[c(2),c(5),c(14),c(3),c(5,1),52,c(4),c(5,3),c(6),c(4,1),c(4,2),c(4,3)];
      const source=Array.from({length:54},(_,i)=>i);
      const deck=[...first,...source.filter(card=>!first.includes(card))];
      const draws=[];
      for(let i=53;i>0;i--) {
        const j=source.indexOf(deck[i]);
        draws.push(j);
        [source[i],source[j]]=[source[j],source[i]];
      }
      draws.push(5,2,1); // Host rolls higher and becomes dealer.
      const original=crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues=buffer=>{
        if(buffer instanceof Uint32Array&&buffer.length===1&&draws.length) {
          buffer[0]=draws.shift();
          if(!draws.length) crypto.getRandomValues=original;
          return buffer;
        }
        return original(buffer);
      };
    });
    await host.game('start').click();
    await guest.game('move:challenge').waitFor();
    await captureTable('blackjack',3);
    await guest.games.screenshot({path:`${shots}/blackjack-challenge-${engine.name()}.png`});
    await guest.game('move:challenge').click();
    await viewer.game('move:challenge').click();
    await host.games.getByText('五小龙（+50）',{exact:true}).waitFor();
    await host.games.getByText('第五张爆牌（-50）',{exact:true}).waitFor();
    assert.equal(await host.games.locator('.mm-bj-next b').innerText(),'弈秋');
    await host.game('close').click();
    console.log(`PASS ${engine.name()} 21 点 dealer Jack with both five-card challenge outcomes`);
  }
  const participants=[host,guest,viewer];
  if(process.env.MIEMIE_TEST_SICHUAN==='1'||process.env.MIEMIE_TEST_RIICHI==='1') {
    const fourth=await player('白榆',{width:390,height:844});
    participants.push(fourth);
    await joinRoom(fourth);
  }
  if(process.env.MIEMIE_TEST_SICHUAN==='1') {
    const fourth=participants[3];
    await host.game('choose:sichuan').click();
    await host.game('open').click();
    await host.games.getByRole('region',{name:'桌上准备'}).waitFor();
    for(const player of participants) {
      await player.game('ready').click();
      await player.game('ready').filter({hasText:'取消准备'}).waitFor();
    }
    await host.page.evaluate(()=>{
      const source=Array.from({length:108},(_,i)=>Math.floor(i/4));
      const remaining=[...source];
      const reserve=tiles=>tiles.forEach(tile=>{
        const i=remaining.indexOf(tile);
        if(i===-1) throw Error('测试牌墙超出四张');
        remaining.splice(i,1);
      });
      const south=[0,1,2,3,4,5,6,7,8,9,10,11,12],west=[0,1,2,3,4,5,6,7,8,12,14,15,16];
      const north=[1,2,3,6,7,8,9,10,11,15,16,17,5];
      reserve([...south,...west,...north,12,5]);
      const east=remaining.filter(tile=>tile<18).slice(0,13);
      reserve(east);
      const wall=[...east,...south,...west,...north,12,5,...remaining];
      const draws=[];
      for(let i=107;i>0;i--) {
        const j=source.indexOf(wall[i]);
        draws.push(j);
        [source[i],source[j]]=[source[j],source[i]];
      }
      const original=crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues=buffer=>{
        if(buffer instanceof Uint32Array&&buffer.length===1&&draws.length) {
          buffer[0]=draws.shift();
          if(!draws.length) crypto.getRandomValues=original;
          return buffer;
        }
        return original(buffer);
      };
    });
    await host.game('start').click();
    await Promise.all(participants.map(player=>player.games.getByRole('button',{name:/缺条/}).click()));
    assert.equal(await host.games.locator('.hand-tile').count(),14);
    assert.equal(await guest.games.locator('.hand-tile').count(),13);
    await host.page.waitForFunction(()=>{
      const clock=document.querySelector('.mm-game-dialog .mm-desk-stage')?.shadowRoot?.querySelector('.clock');
      return clock?.getClientRects().length&&/^\d+ 秒$/.test(clock.textContent);
    });
    const drawn=host.games.locator('.hand-tile[data-drawn]');
    await drawn.click();
    assert.equal(await drawn.getAttribute('aria-pressed'),'true');
    await drawn.click();
    await guest.games.getByRole('button',{name:/^和牌/}).waitFor();
    await captureTable('sichuan',4);
    const hand=await guest.games.locator('.hand-tile').evaluateAll(tiles=>tiles.map(tile=>tile.getAttribute('aria-label')));
    await viewer.games.getByRole('button',{name:/^和牌/}).click();
    await guest.page.reload();
    await guest.boot();
    await host.games.getByText(/等待 弈秋 重连/).waitFor();
    await resumeRoom(guest);
    await guest.openGames();
    await guest.games.getByRole('button',{name:/^和牌/}).waitFor();
    assert.deepEqual(await guest.games.locator('.hand-tile').evaluateAll(tiles=>tiles.map(tile=>tile.getAttribute('aria-label'))),hand);
    await guest.games.screenshot({path:`${shots}/sichuan-mobile-${engine.name()}.png`});
    await guest.games.getByRole('button',{name:/^和牌/}).click();
    await fourth.games.getByRole('button',{name:'自摸',exact:true}).waitFor();
    await host.games.getByText('已和',{exact:true}).nth(1).waitFor();
    assert.equal(await host.games.getByText('已和',{exact:true}).count(),2);
    await host.games.screenshot({path:`${shots}/sichuan-table-${engine.name()}.png`});
    await fourth.games.getByRole('button',{name:'自摸',exact:true}).click();
    await host.games.getByText('血战结算',{exact:true}).waitFor();
    const scores=await host.games.locator('.pointcards li strong').allTextContents();
    assert.equal(scores.reduce((total,score)=>total+Number(score.replace('−','-')),0),0);
    await host.games.getByText('下局庄家 · 松风',{exact:true}).waitFor();
    await fourth.games.getByText('血战结算',{exact:true}).waitFor();
    assert.equal(await fourth.games.locator('.hand-tile').count(),0);
    await host.games.getByRole('button',{name:'离开牌桌'}).click();
    console.log(`PASS ${engine.name()} 四川麻将 four-player WebRTC, tap twice to discard, multi-win, resumed concealed hand, complete settlement`);
  }
  if(process.env.MIEMIE_TEST_RIICHI==='1') {
    await host.game('choose:riichi').click();
    await host.game('open').click();
    for(const player of participants) {
      await player.game('ready').click();
      await player.game('ready').filter({hasText:'取消准备'}).waitFor();
    }
    await host.page.evaluate(()=>{
      const waits=[0,1,2,3,4,5,9,10,11,19,20,13,13];
      const draws=[0]; // The first randomly chosen East player is seat 0.
      for(let east=0;east<4;east++) {
        const south=(east+1)%4;
        const source=Array.from({length:136},(_,i)=>Math.floor(i/4));
        const remaining=[...source];
        const reserve=tiles=>tiles.forEach(tile=>{
          const i=remaining.indexOf(tile);
          if(i<0) throw Error('测试牌墙超出四张');
          remaining.splice(i,1);
        });
        reserve([...waits,...waits,33,18]);
        const dealt=[[],[],[],[]];
        dealt[east]=[...waits];
        dealt[south]=[...waits];
        for(const seat of [0,1,2,3].filter(seat=>seat!==east&&seat!==south)) {
          dealt[seat]=remaining.filter(tile=>tile!==33).slice(0,13);
          reserve(dealt[seat]);
        }
        const deck=[...dealt.flat(),33,18,...remaining];
        for(let i=135;i>0;i--) {
          const j=source.indexOf(deck[i]);
          draws.push(j);
          [source[i],source[j]]=[source[j],source[i]];
        }
      }
      const original=crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues=buffer=>{
        if(buffer instanceof Uint32Array&&buffer.length===1&&draws.length) {
          buffer[0]=draws.shift();
          if(!draws.length) crypto.getRandomValues=original;
          return buffer;
        }
        return original(buffer);
      };
    });
    await host.game('start').click();
    for(const seat of [0,1,2,3]) {
      const east=participants[seat],south=participants[(seat+1)%4];
      try {
        await east.games.locator('.compass-text').getByText(`东${'一二三四'[seat]}局`,{exact:true}).waitFor();
      } catch (error) {
        const states=await Promise.all(participants.map(player=>player.games.locator('.mahjong').innerText()));
        throw new Error(`日麻第 ${seat+1} 手换局时四席视图：${JSON.stringify(states)}`,{cause:error});
      }
      await east.games.getByRole('button',{name:'立直',exact:true}).click();
      const drawn=east.games.locator('.hand-tile[data-drawn]');
      await drawn.click();
      await drawn.click();
      await south.games.getByRole('button',{name:'自摸',exact:true}).waitFor();
      await south.games.getByText(/供托 1 枚/).waitFor();
      if(!seat) {
        await captureTable('riichi',4);
        const faces=south.games.locator('.hand-tile');
        const readHand=()=>faces.evaluateAll(tiles=>tiles.map(tile=>tile.getAttribute('aria-label')));
        const before=await readHand();
        assert.equal(before.length,14);
        assert.equal(await faces.evaluateAll(tiles=>new Set(tiles.map(tile=>tile.getBoundingClientRect().top)).size),1);
        await south.page.reload();
        await south.boot();
        await host.games.getByText(/等待 弈秋 重连/).waitFor();
        await resumeRoom(south);
        await south.openGames();
        await south.games.getByRole('button',{name:'自摸',exact:true}).waitFor();
        assert.deepEqual(await readHand(),before);
        await south.games.screenshot({path:`${shots}/riichi-mobile-${engine.name()}.png`});
      }
      await south.games.getByRole('button',{name:'自摸',exact:true}).click();
      await host.games.locator('.result').getByText('地和',{exact:true}).waitFor();
      if(!seat) await host.games.screenshot({path:`${shots}/riichi-score-${engine.name()}.png`});
      if(seat<3) {
        assert.equal(await host.game('close').count(),0);
        await Promise.all(participants.map(player=>player.games.getByRole('button',{name:'继续东风场',exact:true}).click()));
      }
    }
    await host.games.getByText('东风场结束',{exact:true}).waitFor();
    const scores=await host.games.locator('.pointcards li strong').allTextContents();
    assert.deepEqual(scores.map(Number),[0,0,0,0]);
    await host.games.getByRole('button',{name:'离开牌桌'}).click();
    console.log(`PASS ${engine.name()} 日本麻将 four hand East round, riichi and live deposit, acknowledged transitions, concealed hand resume and full settlement`);
  }
  if(process.env.MIEMIE_TEST_CURRENT_CARD_DESKS==='1') {
    const command=(player,name)=>player.games.locator(`[data-action="${name}"]`);
    const mover=async (players,names)=>{
      for(let attempt=0;attempt<100;attempt++){
        for(const player of players){
          for(const name of names)if(await command(player,name).isEnabled({timeout:100}).catch(()=>false))
            return {player,name};
        }
        if(await host.games.locator('.result').isVisible())return null;
      }
      throw Error('桌面没有可操作的联机席位');
    };
    for(const id of ['sevens','landlord','fast','holdem','blackjack']){
      await host.game('choose:'+id).click();
      await host.game('open').click();
      const hostSeating=host.page.locator(`.mm-game-dialog[data-game="${id}"][data-table-phase="seating"]`);
      await hostSeating.waitFor();
      const count=Number(await hostSeating.getAttribute('data-table-seats'));
      const seated=participants.slice(0,count);
      const spectators=participants.slice(count);
      for(const player of seated){
        const seating=player.page.locator(`.mm-game-dialog[data-game="${id}"][data-table-phase="seating"]`);
        await seating.locator('.mm-desk-stage .seat').nth(2).waitFor();
        await player.game('ready').filter({hasText:'准备'}).click();
        await player.game('ready').filter({hasText:'取消准备'}).waitFor();
      }
      for(const spectator of spectators)assert.equal(await spectator.game('ready').count(),0);
      await host.game('start').click();
      const settle=host.games.locator('.mm-desk-stage .result');
      if(id==='holdem'||id==='blackjack'){
        for(let step=0;step<12&&!await settle.isVisible();step++){
          const move=await mover(seated,id==='holdem'?['fold']:['stand','concede']);
          if(!move)break;
          await command(move.player,move.name).click();
        }
      }else{
        if(id==='landlord'){
          const {player,name}=await mover(seated,['bid-3']);
          await command(player,name).click();
          await host.games.locator('[aria-label="地主底牌"] .card').nth(2).waitFor();
        }
        const {player}=await mover(seated,['hint']);
        const viewport=player.page.viewportSize();
        if(id==='sevens')await player.page.setViewportSize({width:844,height:390});
        await command(player,'hint').click();
        await command(player,'play').click();
        if(id==='sevens')await player.page.setViewportSize(viewport);
        await Promise.all(seated.map(peer=>
          peer.games.locator(id==='sevens'?'.sevens-lane [data-played] .card':'.played .card').first().waitFor()));
        await host.game('table-menu').click();
        await host.game('resign').click();
        await host.page.locator('[data-confirm-accept]').click();
      }
      await Promise.all(seated.map(player=>player.games.locator('.mm-desk-stage .result').waitFor()));
      const headline=async player=>(await player.games.locator('.mm-desk-stage .result h3').innerText()).replaceAll('（你）','');
      const announced=await headline(host);
      assert.ok(announced);
      for(const peer of seated.slice(1))assert.equal(await headline(peer),announced);
      if(id==='holdem'||id==='blackjack')assert.equal(await settle.locator('li').count(),count);
      await command(host,'round-leave').click();
      await guest.games.getByText('等待房主开桌，开桌后自动安排座位。').waitFor();
      console.log(`PASS ${engine.name()} ${id}: current card desk with ${count} seats and ${spectators.length} observers, moves, synchronized settlement and return`);
    }
  }
  const heightBeforeJieqi=await gameHeight(host);
  await host.game('choose:jieqi').click();
  await host.game('open').click();
  for(const player of [host,guest]) {
    await player.game('ready').click();
    await player.game('ready').filter({hasText:'取消准备'}).waitFor();
  }
  // Keep pawn origins stable so a revealed pawn can capture a still-covered pawn.
  await host.page.evaluate(()=>{
    const draws=Array.from({length:14},(_,i)=>14-i);
    const samples=[...draws,...draws];
    const original=crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues=buffer=>{
      if(buffer instanceof Uint32Array&&buffer.length===1&&samples.length){
        buffer[0]=samples.shift();
        if(!samples.length)crypto.getRandomValues=original;
        return buffer;
      }
      return original(buffer);
    };
  });
  await host.game('start').click();
  await guest.games.locator('.mm-xq-piece.covered').nth(29).waitFor();
  assert.equal(await gameHeight(host),heightBeforeJieqi);
  await host.cell(54).click();
  await host.cell(45).click();
  await guest.cell(45).locator('.mm-xq-piece:not(.covered)').waitFor();
  assert.equal(await guest.games.locator('.mm-xq-piece.covered').count(),29);
  await guest.games.locator('[data-board-clock]').filter({hasText:/步时 \d+ 秒/}).waitFor();
  assert.deepEqual(await guest.games.locator('[data-chess-bank]').allTextContents(),['3:00','3:00']);
  await guest.cell(29).click();
  await guest.cell(38).click();
  await host.cell(38).getByText('卒').waitFor();
  await host.cell(45).click();
  await host.cell(36).click();
  await guest.cell(36).getByText('兵').waitFor();
  await guest.cell(38).click();
  await guest.cell(47).click();
  await host.cell(47).getByText('卒').waitFor();
  const hiddenPawn=guest.cell(27).locator('.mm-xq-piece.covered');
  await hiddenPawn.waitFor();
  await host.cell(36).click();
  await host.cell(27).click();
  await Promise.all([host,guest].map(player=>
    player.games.locator('[data-table-seat="0"] [data-captured-piece="bp"]').waitFor()));
  assert.equal(await guest.cell(27).getByText('兵').count(),1);
  console.log(`PASS ${engine.name()} 揭棋 native board, clock and hidden piece reveal over WebRTC`);
  for (const player of participants) await player.game('hide').click();
  for (const player of participants) await player.openLobby();
  for (const player of participants.slice(1)) await player.control('ready').click();
  await host.control('start').click();
  for (const player of participants) {
    const ceremony=player.page.locator('.mm-opening:modal');
    await ceremony.getByRole('button',{name:'踏入故事'}).click();
    await ceremony.waitFor({state:'detached'});
    assert.equal(await player.page.locator('.mm-inline-action').getAttribute('data-dormant'),null);
    assert.equal(await player.page.locator('.mm-inline-action').getAttribute('data-opening-impact'),null);
  }
  const action = host.page.locator('.mm-inline-action');
  await action.locator('[data-act="open:games"]').click();
  assert.ok(await host.games.isVisible());
  await host.game('story').click();
  await host.games.waitFor({state:'hidden'});
  assert.equal(await action.locator('[data-field="action"]').evaluate(node=>node===document.activeElement),true);
  assert.deepEqual(errors,[]);
  console.log(`PASS ${engine.name()} game room: two seats, real moves and capture, spectator, keyboard, both reloads, arena rotation and RP return`);
}
try {
  await run();
} finally {
  await browser?.close();
  server.close();
  signaling?.close();
}
process.exit(0);
