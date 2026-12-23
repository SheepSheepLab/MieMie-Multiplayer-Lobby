// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function lore(scope, block) {
  function scanLines(raw) {
    const clean = raw.replace(/<!--[\s\S]*?-->/gu, '').replace(/\r\n?|\u2028|\u2029/gu, '\n');
    return clean.split('\n').map(line => {
      const whitespace = /^(?:[\t \u3000]|&#x20;|&#32;|&nbsp;)*/iu.exec(line)[0];
      const indent = whitespace.replace(/&#x20;|&#32;|&nbsp;/giu, ' ').replace(/\t|\u3000/gu, '  ').length;
      const text = line.slice(whitespace.length).trimEnd();
      const bullet = /^(?:\\?[-+*][\t \u3000]+|\\?-(?=[【\[])|[•●][\t \u3000]*)(\S.*)$/u.exec(text);
      return { text, indent, bullet:bullet?.[1] };
    });
  }

  function numbered(text) {
    const match = /^([0-9０-９]+[A-Za-zＡ-Ｚ]?|[一二三四五六七八九十]+)\s*\\?([.．、)）])\s*(\S.*)$/u.exec(text);
    if (!match || (/^[.．]$/u.test(match[2]) && /^\d/u.test(match[3].normalize('NFKC')))) return null;
    return { number:match[1], title:match[3] };
  }

  function unwrapTitle(text) {
    const strong = /^\*\*(.+?)\*\*([:：]?)$/u.exec(text);
    return strong ? strong[1]+strong[2] : text;
  }

  function queryHeading(text) {
    const match = /^(?:搜索|查询|检索|查阅)\s*【([^】]+)】\s*[:：]?\s*(.*)$/u.exec(text);
    return match && { title:match[1].trim(), lead:match[2] };
  }

  function majorHeading(text) {
    const heading = /^(?:━{2,}|═{2,}|={2,}|-{2,})\s*(\S.*?)\s*(?:━{2,}|═{2,}|={2,}|-{2,})$/u.exec(text)
      ?? /^#{1,6}(?:[\t ]+|(?=\d+[A-Za-z]?[.．、]))(\S.*)$/u.exec(text);
    if (!heading) return null;
    const title = unwrapTitle(heading[1].trim()).replace(/[\t ]+#+$/u, '');
    return numbered(title) ?? { title };
  }

  function groupOutput(lines, kind) {
    const relevant = lines.filter(row => row.text && !row.bullet);
    const rootIndent = relevant.length ? Math.min(...relevant.map(row => row.indent)) : 0;
    const explicit = relevant.some(row => majorHeading(row.text));
    const sections = [];
    let section;
    for (const row of lines) {
      const text = unwrapTitle(row.text);
      if (!text || /^(?:(?:[-*═━=])\s*){3,}$/u.test(text) || /^```[\w-]*$/u.test(text)) continue;
      let title = null;
      if (!row.bullet) {
        const num = numbered(text);
        const query = kind === 'lore_search' ? queryHeading(num?.title ?? text) : null;
        if (query) title = { ...query, number:num?.number };
        else if (row.indent <= rootIndent) {
          const standalone = /^(?:【([^】]+)】|\[([^\]]+)\])$/u.exec(text);
          title = majorHeading(text) ?? (!explicit ? num ?? (standalone && { title:standalone[1] ?? standalone[2] }) : null);
        }
      }
      if (title) {
        section = { ...title, rows:[] };
        sections.push(section);
        if (title.lead) section.rows.push({ text:title.lead, indent:row.indent });
      } else {
        if (!section) {
          section = { rows:[] };
          sections.push(section);
        }
        section.rows.push(row);
      }
    }
    return sections;
  }

  function fieldParts(text, combat) {
    const input = text.replace(/^\*\*([^*]+?)\*\*(?=\s*[:：])/u, '$1');
    const bracket = /^(?:【([^】]+)】|\[([^\]]+)\])\s*([:：])\s*(.*)$/u.exec(input);
    if (bracket) return { name:bracket[1] ?? bracket[2], sep:bracket[3], body:bracket[4] };
    const colon = /^([^:：<>=＝|｜，。！？\[\]【】]{1,40})\s*([:：])\s*(.*)$/u.exec(input);
    if (colon && !/^\d+$/u.test(colon[1].trim()) && !/[(（][^()（）]*$/u.test(colon[1])) {
      return { name:colon[1].trim(), sep:colon[2], body:colon[3] };
    }
    const equal = combat && /^([\p{L}_][\p{L}\p{N}_ ().（）·\-]{0,38})\s*([=＝])\s*(\S.*)$/u.exec(input);
    return equal ? { name:equal[1].trim(), sep:equal[2], body:equal[3] } : null;
  }

  function renderReading(root, raw, kind) {
    const combat = kind === 'combat_driver';
    const add = (parent, tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      parent.append(node);
      return node;
    };
    const sections = groupOutput(scanLines(raw), kind);
    if (!sections.length) {
      add(root, 'p', 'rd-empty', '暂无内容');
      return;
    }
    for (const section of sections) {
      const panel = add(root, 'section', section.title ? 'rd-section' : 'rd-section rd-section-unheaded');
      if (section.title) {
        const heading = add(panel, 'h3', 'rd-section-title');
        if (section.number) add(heading, 'span', 'rd-number', section.number);
        add(heading, 'span', 'rd-title-text', section.title);
      }
      const rows = add(panel, 'div', 'rd-rows');
      let list;
      for (const row of section.rows) {
        const source = unwrapTitle(row.bullet ?? row.text);
        if (!source) continue;
        const parts = fieldParts(source, combat);
        const step = combat && /^(?:step|步骤|阶段)\s*[0-9０-９一二三四五六七八九十]+[A-Za-z]?\s*[:：.．、]/iu.test(source);
        const subhead = combat && (step || (parts && !parts.body));
        if (subhead) {
          list = null;
          add(rows, 'h4', 'rd-subhead', step ? source : parts.name);
          continue;
        }
        let item;
        if (row.bullet !== undefined) {
          if (!list) {
            list = add(rows, 'ul', 'rd-list');
            list.setAttribute('role','list');
          }
          item = add(list, 'li', 'rd-bullet');
          if (combat && row.indent >= 2) item.classList.add('rd-indented');
          item = add(item, 'div', 'rd-bullet-copy');
        } else {
          list = null;
          item = add(rows, 'div', 'rd-row');
        }
        if (parts?.body) {
          const value = add(item, 'div', combat ? 'rd-field' : 'rd-inline-field');
          add(value, 'strong', 'rd-key', parts.name + parts.sep);
          add(value, 'span', parts.sep === '=' || parts.sep === '＝' ? 'rd-formula' : 'rd-value', parts.body);
        } else item.textContent = source;
      }
    }
  }

  const root = scope.querySelector('main');
  root.dataset.reader = block.tag;
  renderReading(root,block.body,block.tag);
}
