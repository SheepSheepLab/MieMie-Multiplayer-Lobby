// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function choices(scope, block) {
  function parseMiemieChoices(text) {
    const lead = [];
    const choices = [];
    let current;
    for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
      const match = line.match(/^\s*([A-Za-zＡ-Ｚａ-ｚ]|\d{1,3})([.．、:：)）])[\t ]*(.*)$/u);
      const decimal = match && /^\d+$/.test(match[1]) && /^[.．]$/.test(match[2]) && /^\d+(?:\s|$)/.test(match[3]);
      if (match && !decimal) {
        current = { key: match[1].normalize('NFKC').toUpperCase(), lines: [match[3]] };
        choices.push(current);
      } else {
        (current?.lines ?? lead).push(line);
      }
    }
    return {
      lead: lead.join('\n').trim(),
      choices: choices.map(({ key, lines }) => ({ key, text: lines.join('\n').trim() })).filter(choice => choice.text),
    };
  }


  const root=scope.getElementById('mafx-choice-stage');
  const { lead, choices } = parseMiemieChoices(block.body);
  if(!choices.length) {
    root.classList.add('miemie-action-source');
    root.textContent=block.body;
    return;
  }
  // An isolated display may select visible text but must never type into a player's composer.
  const doc=document;
  const add = (parent, tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  };

  const scroll = add(root, 'div', 'miemie-action-scroll');
  scroll.setAttribute('aria-label', '行动选项');
  scroll.tabIndex = 0;
  if (lead) add(scroll, 'p', 'miemie-action-lead', lead);
  const list = add(scroll, 'div', 'miemie-action-list');
  for (const {key,text} of choices) {
    const item = add(list, 'button', 'miemie-action-choice');
    item.type='button';
    add(item, 'span', 'miemie-action-key', key);
    const content=add(item,'span','miemie-action-text',text);
    item.addEventListener('click', () => {
      const range=document.createRange();
      range.selectNodeContents(content);
      const selection=document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  }
}
