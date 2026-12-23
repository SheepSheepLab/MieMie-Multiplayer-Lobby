// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function combat(scope, block) {
  function readHeading(text) {
    const framed = text.match(/^(?:━{2,}|═{2,}|={2,}|-{2,})\s*(.+?)\s*(?:━{2,}|═{2,}|={2,}|-{2,})$/u);
    const markdown = text.match(/^#{1,6}\s*(\S.*?)\s*#*$/u);
    const bracket = text.match(/^(?:【([^】]+)】|\[([^\]]+)\])$/u);
    const title = framed?.[1] ?? markdown?.[1] ?? bracket?.[1] ?? bracket?.[2] ?? text;
    const index = title.match(/^([0-9０-９]+[A-Z]?|[一二三四五六七八九十]+)\s*\\?[.．、)）]\s*(\S.*)$/iu);
    if (index && /^[.．][\d０-９]/u.test(title.slice(index[1].length))) return null;
    if (!framed && !markdown && !bracket && !index) return null;
    return { title: index?.[2] ?? title, number: index?.[1] };
  }

  function readField(text) {
    const colon = text.match(/^(?:【([^】]+)】|\[([^\]]+)\]|([^:：<>=＝|｜，。！？；;\[\]【】]{1,40}))\s*[:：]\s*(.*)$/u);
    if (colon && !/^(?:[\d０-９]+|.*[(（][^()（）]*)$/u.test((colon[1] ?? colon[2] ?? colon[3]).trim())) {
      return { label: (colon[1] ?? colon[2] ?? colon[3]).trim(), body: colon[4], assignment: false };
    }
    const equals = text.match(/^([\p{L}_][\p{L}\p{N}_ ().（）·-]{0,38})\s*[=＝]\s*(\S.*)$/u);
    return equals ? { label: equals[1].trim(), body: equals[2], assignment: true } : null;
  }

  function readPhases(input) {
    const phases = [];
    let phase;
    let group;
    const lines = input.replace(/<!--[\s\S]*?-->/gu, '').replace(/\r\n?|\u2028|\u2029/gu, '\n').split('\n');
    for (const original of lines) {
      const line = original.replace(/^(?:[\t \u3000]|&#32;|&#x20;|&nbsp;)*/iu, indent =>
        indent.replace(/&#32;|&#x20;|&nbsp;/giu, ' ').replace(/[\t\u3000]/gu, '  '));
      const indent = line.length - line.trimStart().length;
      const text = line.trim().replace(/^\*\*(.+?)\*\*([：:]?)$/u, '$1$2');
      if (!text || /^(?:([-━=*═])\s*){3,}$/u.test(text) || /^\x60{3}[\w-]*$/u.test(text)) continue;
      const bullet = text.match(/^(?:\\?[-+*]\s+|\\?-(?=[【\[])|[•●]\s*)(\S.*)$/u);
      const heading = !indent && !bullet ? readHeading(text) : null;
      if (heading) {
        phase = { ...heading, rows: [] };
        phases.push(phase);
        group = null;
        continue;
      }
      if (!phase) {
        phase = { rows: [] };
        phases.push(phase);
      }
      const body = bullet?.[1] ?? text;
      const field = readField(body);
      if (group && ((group.bullet && indent <= group.indent) || (!group.bullet && indent <= group.indent && field))) {
        group = null;
      }
      if (field && !field.body) {
        const nextGroup = { label: field.label, rows: [], bullet: !!bullet, indent };
        (group?.rows ?? phase.rows).push(nextGroup);
        if (!group) group = nextGroup;
      } else {
        (group?.rows ?? phase.rows).push({ text: body, field, bullet: !!bullet });
      }
    }
    return phases;
  }

  function add(parent, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }

  const isFormula = (text) =>
    /(?:>=|<=|[=＝><≥≤×*])/u.test(text) && (text.match(/[+−-]?\d+(?:\.\d+)?/gu)?.length ?? 0) >= 2;
  const isBareFormula = row => !row.field && !row.bullet && isFormula(row.text ?? '');

  function writeValue(node, text, highlight) {
    if (!highlight) {
      node.textContent = text;
      return;
    }
    node.classList.add('cb-calc');
    const pieces = text.split(/([+−-]?\d+(?:\.\d+)?%?)/gu);
    for (const [index, piece] of pieces.entries()) {
      if (index % 2) add(node, 'strong', '', piece);
      else node.append(piece);
    }
  }

  function writeLine(node, row) {
    if (row.field) {
      node.classList.add('cb-field');
      if (row.field.label.length > 14) node.classList.add('cb-long-field');
      add(node, 'span', 'cb-label', row.field.label);
      const value = add(node, 'div', 'cb-value');
      const shortStat = /^\s*[+−-]?\d+(?:\.\d+)?\s*(?:[A-Za-z%]{1,5}(?=[\s(（]|$)|$)/u.test(row.field.body);
      writeValue(value, row.field.body, row.field.assignment || shortStat || isFormula(row.field.body));
    } else {
      const showFormula = isBareFormula(row);
      if (showFormula) node.classList.add('cb-formula');
      writeValue(node, row.text, showFormula);
    }
  }

  function writeGroup(parent, row) {
    const box = add(parent, 'div', 'cb-group');
    add(box, 'h4', 'cb-group-heading', row.label);
    if (row.rows.length) writeRows(box, row.rows);
    return box;
  }

  function writeRows(parent, rows) {
    let list;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row.rows) {
        list = null;
        if (row.bullet && row.rows.length && rows[i + 1]?.bullet && rows[i + 1]?.rows?.length) {
          const pairs = add(parent, 'div', 'cb-pairs');
          writeGroup(pairs, row);
          writeGroup(pairs, rows[i + 1]);
          i += 1;
        } else writeGroup(parent, row);
      } else if (row.bullet) {
        list ??= add(parent, 'ul', 'cb-list');
        list.setAttribute('role', 'list');
        writeLine(add(list, 'li', ''), row);
      } else {
        list = null;
        writeLine(add(parent, 'div', 'cb-line'), row);
      }
    }
  }

  function writePhase(parent, phase) {
    const section = add(parent, 'section', 'cb-phase');
    if (phase.title) {
      const heading = add(section, 'h3', 'cb-phase-heading');
      if (phase.number) add(heading, 'span', 'cb-number', phase.number);
      const withNote = phase.title.match(/^(\S.*?)\s*([（(][^()（）]+[）)])$/u);
      add(heading, 'span', '', withNote?.[1] ?? phase.title);
      if (withNote) add(heading, 'span', 'cb-title-note', withNote[2]);
    }
    const content = add(section, 'div', 'cb-lines');
    writeRows(content, phase.rows);
  }

  const root = scope.querySelector('main[data-reader="combat_driver"]');
  const phases = readPhases(block.body);
  if (phases.length) {
    for (const phase of phases) writePhase(root, phase);
  } else {
    add(root, 'p', 'cb-line', '暂无战斗记录');
  }
}
