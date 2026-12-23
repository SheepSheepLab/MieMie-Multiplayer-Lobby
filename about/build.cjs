// SPDX-License-Identifier: GPL-3.0-or-later
// Contributors belong to this project. File credits and bundled libraries are
// separate sources. Resolve them at build time, without any runtime requests.
const fs = require('node:fs');
const path = require('node:path');
const root = path.dirname(__dirname);
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// Small, build-only subset used by the repository policies. Escape all text and
// never turn raw HTML, embedded images or local file paths into active elements.
function markdown(text, repository) {
  function inline(value) {
    return escape(value).replace(/\x60([^\x60]+)\x60|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g, (_, code, bold, label, url) => {
      if (code) return '<code>' + code + '</code>';
      if (bold) return '<strong>' + bold + '</strong>';
      if (!/^https:\/\//.test(url)) {
        if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(url) || url.includes('..')) return label;
        url = repository + '/blob/main/' + url;
      }
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let html = '';
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const tag = 'h'+heading[1].length;
      html += '<'+tag+'>'+inline(heading[2])+'</'+tag+'>';
    } else if (/^\x60{3}/.test(line)) {
      const start = i + 1;
      while (++i < lines.length && !/^\x60{3}/.test(lines[i])) {}
      html += '<pre>'+escape(lines.slice(start,i).join('\n'))+'</pre>';
    } else if (/^\|/.test(line) && /^\|[ :|-]+\|$/.test(lines[i+1])) {
      const cells = (value,tag) => '<tr>'+value.trim().slice(1,-1).split('|').map(cell => '<'+tag+'>'+inline(cell.trim())+'</'+tag+'>').join('')+'</tr>';
      html += '<table><thead>'+cells(line,'th')+'</thead><tbody>';
      i++;
      while (lines[i+1]?.startsWith('|')) html += cells(lines[++i],'td');
      html += '</tbody></table>';
    } else if (/^[-*] /.test(line)) {
      html += '<ul><li>'+inline(line.slice(2))+'</li>';
      while (/^[-*] /.test(lines[i+1])) html += '<li>'+inline(lines[++i].slice(2))+'</li>';
      html += '</ul>';
    } else if (/^> /.test(line)) {
      html += '<blockquote>'+inline(line.slice(2))+'</blockquote>';
    } else {
      const start=i;
      while (lines[i+1]?.trim() && !/^(?:[-*#>]\s|\||\x60{3})/.test(lines[i+1])) i++;
      html += '<p>'+inline(lines.slice(start,i+1).join('\n'))+'</p>';
    }
  }
  return html;
}

module.exports = function buildAbout(bundled = []) {
  const info = JSON.parse(read('about/product.json'));
  const pkg = JSON.parse(read('package.json'));
  const {version} = pkg;
  if (fs.existsSync(path.join(root,'manifest.json'))) {
    const manifest = JSON.parse(read('manifest.json'));
    if (manifest.name !== info.name || manifest.repository !== info.repository || manifest.version !== version ||
        manifest.license !== 'GPL-3.0-or-later' || manifest.author !== 'SheepSheep') throw Error('About metadata mismatch');
  }
  const overview = read('about/overview.html').replace(/\{\{(\w+)\}\}/g, (_,key) => escape(key==='version' ? version : info[key]));
  const notice = fs.existsSync(path.join(root,'THIRD_PARTY_NOTICES.txt')) ? 'THIRD_PARTY_NOTICES.txt' : 'THIRD_PARTY_NOTICES.md';
  const files = fs.existsSync(path.join(root,'licenses')) ?
    fs.readdirSync(path.join(root,'licenses'), {withFileTypes:true}).filter(row => row.isFile()).map(row => 'licenses/'+row.name).sort() : [];
  if (info.theme==='hub') files.push('src/vendor/qrcode-generator-LICENSE');
  const reader = file => '<div class="reader">'+(file.endsWith('.md') ? markdown(read(file),info.repository) : '<pre>'+escape(read(file))+'</pre>')+'</div>';
  // Never infer participants from a dependency, file header, or another project.
  const authors = read('AUTHORS.md').replace(/^# [^\n]*\n/, '');
  const people = '<div class="reader people">'+markdown(authors, info.repository)+'</div>';
  const credits = read('about/credits.html').replace('{{bundled}}',()=>bundled.map(m =>
    '<p><strong>'+escape(m.name)+' '+escape(m.version)+'</strong><br>作者 · '+escape(m.author)+'</p>').join(''));
  const filesHtml = files.map(file => {
    const name = path.basename(file);
    const label = info.licenseTitles?.[name] || name;
    return '<details data-license="'+escape(name)+'"><summary>'+escape(label)+'</summary>'+reader(file)+'</details>';
  }).join('');
  const sources = '<div class="reader sources">'+credits+
    (filesHtml ? '<h2>组件与素材许可</h2>'+filesHtml : '')+
    '<details class="notices"><summary>完整来源与许可声明</summary>'+reader(notice)+'</details></div>';
  const hint = '<p class="hint">'+escape(info.rights)+'<br>本软件按 GNU GPL 第 3 版或任何后续版本授权。你可以按该许可修改并再分发本软件。在适用法律允许的范围内，除另有明确约定外，本软件不提供任何担保。</p>';
  return {
    name:info.name, version, theme:info.theme, css:read('about/page.css'), shell:read('about/shell.html'),
    views:{
      about:['关于与许可',overview],
      people:['贡献者与致谢',people],
      legal:['开源许可证',hint+reader('LICENSE')],
      brand:['品牌与素材',reader('ASSETS-LICENSE.md')+'<hr>'+reader('BRAND.md')],
      notice:['第三方许可',sources],
    },
  };
};
