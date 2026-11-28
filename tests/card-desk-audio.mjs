import assert from 'node:assert/strict';

// Only the shuffled deck is fixed. Every bid, move and pass travels through the room.
export async function checkCardDeskAudio(host,guest,viewer,joinRoom){
  const players=[host,guest,viewer];
  await joinRoom(guest);
  await joinRoom(viewer);
  await Promise.all(players.map(player=>player.page.emulateMedia({reducedMotion:'no-preference'})));
  for(const player of players)await player.page.evaluate(()=>{
    window.cardSounds=[];
    const proto=AudioBufferSourceNode.prototype, start=proto.start;
    proto.start=function(...args){
      const result=start.apply(this,args);
      const data=this.buffer?.getChannelData(0);
      if(this.context.state==='running'&&data?.some(sample=>Math.abs(sample)>.01))
        window.cardSounds.push(Math.round(this.buffer.duration*1000));
      return result;
    };
  });
  await host.game('choose:landlord').click();
  await host.game('open').click();
  for(const player of players){
    assert.ok(await player.games.locator('.mm-table-ready').getByRole('button',{name:'准备',exact:true}).isVisible());
    await player.game('ready').click();
  }
  await host.games.screenshot({path:'test-results/game-room/landlord-ready-desktop.png'});
  await host.page.evaluate(()=>{
    const hand=[0,13,26,39,52,53,1,14,27,2,15,28];
    const deck=Array(54), pool=Array.from({length:54},(_,i)=>i);
    hand.forEach((card,i)=>{deck[3*i]=card;});
    const rest=pool.filter(card=>!hand.includes(card));
    for(let i=0;i<deck.length;i++)deck[i]??=rest.shift();
    const choices=[];
    for(let i=53;i>0;i--){const j=pool.indexOf(deck[i]);choices.push(j);[pool[i],pool[j]]=[pool[j],pool[i]];}
    const original=crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues=function(buffer){
      if(buffer instanceof Uint32Array&&buffer.length===1&&choices.length){buffer[0]=choices.shift();return buffer;}
      return original(buffer);
    };
  });
  const heard=(player,ms)=>player.page.waitForFunction(ms=>window.cardSounds.includes(ms),ms,{timeout:3500});
  await host.game('start').click();
  await host.games.locator('.shuffle-sequence').waitFor();
  await Promise.all(players.map(p=>heard(p,962)));
  await Promise.all(players.map(p=>heard(p,430)));
  for(const player of players)assert.ok(await player.page.evaluate(()=>window.cardSounds.indexOf(962)<window.cardSounds.indexOf(430)));
  const desk=host.games.locator('.mm-desk-stage');
  await desk.getByRole('button',{name:'叫 3 分'}).click();
  await Promise.all(players.map(p=>heard(p,300)));
  await guest.games.locator('[data-effect="landlord"] [data-sprite="landlord-flare"]').waitFor();
  await viewer.game('sound').click();
  for(const [name,cards,ms] of [['bomb',[0,13,26,39],960],['rocket',[52,53],1120],['plane',[1,14,27,2,15,28],940]]){
    for(const card of cards)await desk.locator('button[data-card="'+card+'"]').press('Enter');
    await desk.getByRole('button',{name:'出牌',exact:true}).click();
    const effect=guest.games.locator('[data-effect="'+name+'"]');
    await effect.waitFor();
    assert.deepEqual(await effect.locator('[data-sprite]').evaluateAll(nodes=>nodes.map(node=>node.dataset.sprite)),
      name==='rocket'?['rocket-launch','rocket-burst']:[name==='bomb'?'bomb-burst':'plane-pass']);
    assert.ok(await effect.locator('[data-sprite]').first().evaluate(node=>
      getComputedStyle(node).backgroundImage.startsWith('url("data:image/png;base64,')));
    if(name==='rocket')assert.equal(await effect.locator('strong').textContent(),'王炸');
    if(name==='bomb'||name==='rocket')assert.ok(await guest.games.locator('.mm-desk-stage .table').evaluate(table=>
      table.getAnimations().some(animation=>animation.effect.getKeyframes().some(frame=>frame.translate&&frame.translate!=='0px'))));
    await Promise.all([heard(host,ms),heard(guest,ms)]);
    if(name==='bomb'){
      assert.ok(!await viewer.page.evaluate(()=>window.cardSounds.includes(960)));
      await viewer.game('sound').click();
    }else await heard(viewer,ms);
    await guest.games.getByRole('button',{name:'过牌',exact:true}).click();
    await viewer.games.getByRole('button',{name:'过牌',exact:true}).click();
  }
  await heard(host,282); // The supplied card-flip sample plays on selection.
  await heard(host,130);
  await Promise.all(players.map(player=>player.page.emulateMedia({reducedMotion:'reduce'})));
  const menu=host.game('table-menu');
  assert.equal(await host.game('resign').isVisible(),false);
  const footer=host.games.locator('.mm-gm-footer');
  const footerBefore=await footer.boundingBox();
  await menu.click();
  assert.equal(await menu.getAttribute('aria-expanded'),'true');
  assert.equal(await host.game('resign').isVisible(),true);
  assert.deepEqual(await footer.boundingBox(),footerBefore);
  await host.games.screenshot({path:'test-results/game-room/landlord-table-menu-desktop.png'});
  await host.page.setViewportSize({width:390,height:750});
  const panel=await host.games.getByRole('group',{name:'桌上操作'}).boundingBox();
  const room=await host.games.boundingBox();
  assert.ok(panel.x>=room.x&&panel.x+panel.width<=room.x+room.width);
  await host.games.screenshot({path:'test-results/game-room/landlord-table-menu-mobile.png'});
  await host.page.keyboard.press('Escape');
  assert.equal(await host.game('resign').isVisible(),false);
  assert.equal(await menu.evaluate(el=>el===document.activeElement),true);
  await host.page.setViewportSize({width:1120,height:990});
  await menu.click();
  await host.game('resign').click();
  await host.page.locator('[data-confirm-accept]').click();
  const result=host.games.locator('.result');
  await result.waitFor();
  assert.equal(await host.games.locator('.mm-desk-ready').textContent(),'');
  assert.equal(await result.getByRole('button').count(),2);
  await host.games.screenshot({path:'test-results/game-room/landlord-result-desktop.png'});
  for(const player of players){
    await player.games.getByRole('button',{name:'再来一局'}).click();
  }
  await host.games.getByText('第 2 局',{exact:true}).waitFor();
  assert.equal(await host.games.locator('.mm-table-ready').count(),0);
}
