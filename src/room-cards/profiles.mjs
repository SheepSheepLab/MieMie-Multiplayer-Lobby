// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function profiles(scope, block) {
  function parseSpecialStatus(text) {
    const source = text.replace(/<!--[\s\S]*?-->/gu,'').replace(/\r\n?/g,'\n').trim();
    const pattern = /^[\t ]*\[([^/\[\]\n][^\[\]\n]*)\][\t ]*([\s\S]*?)\[\/\1\]/gmu;
    const profiles = [...source.matchAll(pattern)].map(([,name,body]) => ({ name:name.trim(), body:body.trim() }));
    const fallback = source.replace(/^[\t ]*\*{3}[\t ]*$/gmu,'').trim();
    return profiles.length ? profiles : fallback ? [{ name:'',body:fallback }] : [];
  }

  const fold = scope.querySelector('.ss-fold');
  const toolbar = fold.querySelector('.ss-toolbar');
  const roster = fold.querySelector('.ss-roster');
  const page = fold.querySelector('.ss-page');
  const header = page.querySelector('.ss-page-head');
  const pane = page.querySelector('.ss-profile');
  const profiles = parseSpecialStatus(block.body);
  const add = (parent,tag,className,text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  };
  if (!profiles.length) {
    add(pane,'p','ss-prose','暂无特殊状态记录');
    return;
  }

  function showProfile({name,body}) {
    pane.replaceChildren();
    const rows = body.split('\n');
    const leadingName = rows[0]?.trim().replace(/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0E\uFE0F\u200D]+\s*/u,'');
    if (name && (leadingName === name || leadingName === `[${name}]`)) rows.shift();
    const fields = [];
    const preface = [];
    for (const raw of rows) {
      const line = raw.trim();
      if (!line || line === '***') continue;
      const field = /^([^:：]{1,40})[:：][\t ]*(.*)$/u.exec(line);
      if (field) fields.push({ label:field[1].trim(), value:field[2] });
      else if (fields.length) fields.at(-1).value += '\n' + line;
      else preface.push(line);
    }
    if (preface.length) add(pane,'p','ss-prose',preface.join('\n'));
    if (fields.length) {
      const list = add(pane,'dl','ss-fields');
      for (const {label,value} of fields) {
        const row = add(list,'div','ss-field');
        add(row,'dt','',label);
        add(row,'dd','',value.trimStart());
      }
    }
    if (!fields.length && !preface.length) add(pane,'p','ss-prose','暂无状态记录');
    pane.scrollTop = 0;
  }

  if (!profiles[0].name) {
    showProfile(profiles[0]);
    return;
  }
  toolbar.hidden = false;
  const tabs = profiles.map(({name},index) => {
    const tab = add(roster,'button','ss-tab',name);
    tab.type = 'button';
    tab.title = name;
    tab.id = `ss-profile-tab-${index}`;
    tab.setAttribute('role','tab');
    tab.setAttribute('aria-controls',page.id);
    tab.addEventListener('click',() => select(index));
    return tab;
  });
  page.setAttribute('role','tabpanel');
  header.hidden = false;
  let selected = 0;
  function select(index,focus=false) {
    selected = index;
    tabs.forEach((tab,i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected',String(i === index));
    });
    const tab = tabs[index];
    page.setAttribute('aria-labelledby',tab.id);
    header.firstElementChild.textContent = profiles[index].name;
    showProfile(profiles[index]);
    if (!fold.open) return;
    if (focus) tab.focus({preventScroll:true});
    const visible = roster.getBoundingClientRect();
    const position = tab.getBoundingClientRect();
    if (position.left < visible.left) roster.scrollLeft += position.left-visible.left;
    else if (position.right > visible.right) roster.scrollLeft += position.right-visible.right;
    if (position.top < visible.top) roster.scrollTop += position.top-visible.top;
    else if (position.bottom > visible.bottom) roster.scrollTop += position.bottom-visible.bottom;
  }
  roster.addEventListener('keydown',event => {
    let index;
    if (['ArrowRight','ArrowDown'].includes(event.key)) index = (selected+1)%tabs.length;
    else if (['ArrowLeft','ArrowUp'].includes(event.key)) index = (selected+tabs.length-1)%tabs.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = tabs.length-1;
    else return;
    event.preventDefault();
    select(index,true);
  });

  function syncOrientation() {
    const vertical = getComputedStyle(roster).flexDirection === 'column';
    roster.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
  }
  fold.addEventListener('toggle',syncOrientation);
  new ResizeObserver(syncOrientation).observe(toolbar);
  select(0);
}
