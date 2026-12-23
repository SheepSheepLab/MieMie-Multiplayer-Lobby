// The visible lines are data, never HTML or code from the room.
export function locator(scope,block) {
  const list=document.createElement('div');
  list.className='locator-capsules';
  list.style.cssText='margin:10px 0;display:flex;flex-direction:column;align-items:flex-start;gap:8px;font-size:.75em;color:#fff';
  for (const line of block.body.split(/\r?\n/)) {
    const text=line.trim().replace(/^📅\uFE0F?\s*时间\s*[:：]\s*/, '📅 ').replace(/^📍\uFE0F?\s*地点\s*[:：]\s*/, '📍 ');
    if (!text) continue;
    const chip=document.createElement('span');
    chip.style.cssText='padding:4px 10px;background:rgba(100,100,100,.12);border-radius:9999px;border:1px solid rgba(120,120,120,.2);max-width:100%;box-sizing:border-box;overflow-wrap:anywhere';
    chip.textContent=text;
    list.append(chip);
  }
  scope.append(list);
}
