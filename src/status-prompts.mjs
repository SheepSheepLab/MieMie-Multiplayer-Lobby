// Signature convention shared with MieMie Preset Manager (SheepSheepLab).
const signature = /^[\t ]*(?:(?:作者[：:]|——)[\t ]*)?SheepSheep[\t ]*$/mu;
const summaryMacro = /\{\{\s*getvar::status_format_f\s*\}\}/i;

export function findFormatSection(preset) {
  const active = preset?.prompts ?? [];
  const signed = [...active, ...(preset?.prompts_unused ?? [])].some(prompt =>
    prompt?.name?.trim() === '📜说明' && signature.test(prompt.content ?? ''));
  if (!signed) return null;
  const format = active.find(prompt => prompt.enabled !== false &&
    (prompt.id === '72ffe882-e589-4382-933e-fd6c30fc77ec' || /^(?:⚙️?)?格式$/u.test(prompt.name?.trim())) &&
    summaryMacro.test(prompt.content));
  if (!format) return null;
  // Identify the rendered format section even when Tavern merges system messages.
  const [before, after] = format.content.split(summaryMacro);
  const heading = before.trimStart().split(/\r?\n/)[0].trim();
  const end = after.split(/\r?\n/).map(line => line.trim()).find(line =>
    line && !line.startsWith('→') && !line.includes('{{'));
  const arrows = before.match(/^[\t ]*→/gm) ?? [];
  if (!heading || heading.includes('{{') || !arrows.length || !/→[\t ]*$/.test(before)) return null;
  return {heading, end, slot:arrows.length - 1};
}

export function expandStatusPrompts(text, seats, section) {
  const wrap = (seat, body) => `<user${seat}>${body}</user${seat}>`;
  const expanded = text.replace(/<status_format>([\s\S]*?)<\/status_format>/g, (template, contents) => {
    if (/<\/?user\d+>|<status_format>/.test(contents)) return template;
    const blocks = contents.match(/<status>[\s\S]*?<\/status>/g);
    if (blocks?.length !== 1) return template;
    return seats.map(seat => template.replace(blocks[0], () => wrap(seat, blocks[0]))).join('\n');
  });
  if (!section) return expanded;
  const start = expanded.indexOf(section.heading);
  if (start < 0) return expanded;
  const boundary = section.end ? expanded.indexOf(section.end, start + section.heading.length) : expanded.length;
  if (boundary < 0) return expanded;
  const summary = expanded.slice(start, boundary);
  const arrows = [...summary.matchAll(/^[\t ]*→[\t ]*/gm)];
  const arrow = arrows[section.slot];
  if (!arrow) return expanded;
  const slotStart = start + arrow.index;
  const slotEnd = arrows[section.slot + 1] ? start + arrows[section.slot + 1].index : boundary;
  const slot = expanded.slice(slotStart + arrow[0].length, slotEnd);
  const match = /^(\s*)(<status>(?:(?!<\/?status>)[\s\S])*<\/status>)(\s*)$/.exec(slot);
  if (!match) return expanded;
  const rows = seats.map(seat => arrow[0] + match[1] + wrap(seat, match[2]));
  return expanded.slice(0, slotStart) + rows.join('\n') + match[3] + expanded.slice(slotEnd);
}
