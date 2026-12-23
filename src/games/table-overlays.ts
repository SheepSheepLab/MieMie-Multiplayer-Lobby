const arrowBack = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7M5 12h14"/></svg>';

export const tableRuleSubtitles = {
  xiangqi: 'XIANGQI RULES', jieqi: 'JIEQI RULES', sevens: 'SEVENS RULES', landlord: 'LANDLORD RULES',
  fast: 'PAO DE KUAI RULES', holdem: 'HOLD’EM RULES', blackjack: 'BLACKJACK RULES',
  sichuan: 'SICHUAN RULES', riichi: 'RIICHI RULES',
};

export function tableRulesMarkup(id: string, title: string, game: keyof typeof tableRuleSubtitles, copy: string, closeAttributes: string, copyAttributes = '') {
  return `<section id="${id}" class="mm-table-rules" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
    <header class="mm-table-rules-head">
      <h2 id="${id}-title">本桌规则<span> · ${title}</span></h2>
      <span class="mm-table-rules-kicker" aria-hidden="true">${tableRuleSubtitles[game]}</span>
    </header>
    <div class="mm-table-rules-copy" tabindex="0" ${copyAttributes}>${copy}</div>
    <div class="mm-table-rules-fade" aria-hidden="true"></div>
    <div class="mm-table-rules-dock"><button type="button" class="mm-table-rules-back" ${closeAttributes}>${arrowBack}<span>返回牌桌</span></button></div>
  </section>`;
}

export function mountTableSoundNotice(host: Window, parent: HTMLElement) {
  const notice = parent.ownerDocument.createElement('div');
  notice.className = 'mm-table-sound-notice';
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-atomic', 'true');
  parent.append(notice);
  let timer: number | undefined;

  function clear() {
    host.clearTimeout(timer);
    notice.removeAttribute('data-shown');
    notice.textContent = '';
  }

  return {
    show(muted: boolean) {
      host.clearTimeout(timer);
      notice.textContent = muted ? '已静音' : '已开启牌桌音效';
      notice.setAttribute('data-shown', '');
      timer = host.setTimeout(() => {
        notice.removeAttribute('data-shown');
        timer = host.setTimeout(clear, 200);
      }, 1450);
    },
    clear,
  };
}
