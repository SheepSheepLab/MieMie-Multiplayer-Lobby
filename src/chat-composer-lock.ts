const nativeButtons = '#send_but, #option_regenerate, #option_continue, #mes_continue, #mes_impersonate, .swipe_left, .swipe_right, .mes_img_swipe_left, .mes_img_swipe_right, .mes_create_branch, .mes_create_bookmark, #option_new_bookmark';
const swipePickerControls = '.swipes-counter, .mes_swipe_picker';

export function createChatComposerLock(doc: Document, actionPanel: HTMLElement) {
  let input: HTMLTextAreaElement | null = null;
  let replaced: HTMLElement | null = null;
  let host=false;
  let readOpening:(()=>{canAdvance:boolean}|null)|undefined;
  let originalReadOnly = false;
  const stop = (event: Event) => {
    if (!input) return;
    const target = event.target && 'closest' in event.target ? event.target as Element : null;
    const form = input.closest('#send_form');
    const key = event.type === 'keydown' ? (event as KeyboardEvent).key : '';
    const shortcut = ['ArrowLeft', 'ArrowRight'].includes(key) && !target?.closest('input, textarea, select, [contenteditable], .mm-lobby');
    const opensSwipePicker = target?.closest(swipePickerControls) &&
      (['click', 'touchstart', 'contextmenu'].includes(event.type) || [' ', 'Enter'].includes(key));
    const opening=target?.closest('#chat > .mes[mesid="0"]');
    if(host&&opening&&target?.closest('.swipe_left,.swipe_right,'+swipePickerControls)){
      const swipe=readOpening?.();
      if(swipe&&(!target.closest('.swipe_right')||swipe.canAdvance))return;
    }
    const guestEdit=!host&&target?.closest('#chat .mes_edit,#chat .mes_edit_delete,#chat .mes_delete');
    const blocked = guestEdit || opensSwipePicker || (event.type === 'click' && target?.closest(nativeButtons))
      || (event.type === 'submit' && target === form)
      || (target === input && key === 'Enter') || shortcut;
    if (blocked) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  const events = ['click', 'submit', 'keydown', 'touchstart', 'contextmenu'];
  for (const name of events) doc.addEventListener(name, stop, {capture:true,passive:false});

  function sync(locked: boolean,isHost=false,opening?:()=>{canAdvance:boolean}|null) {
    host=isHost;
    readOpening=opening;
    const next = locked ? doc.querySelector<HTMLTextAreaElement>('#send_textarea') : null;
    const anchor = next?.closest<HTMLElement>('#send_form') ?? next;
    if (next === input && anchor === replaced && (!anchor || anchor.nextElementSibling === actionPanel)) return !!next;
    if (input) input.readOnly = originalReadOnly;
    replaced?.classList.remove('mm-native-composer-replaced');
    actionPanel.remove();
    input = next;
    replaced = anchor;
    if (input && anchor) {
      originalReadOnly = input.readOnly;
      input.readOnly = true;
      anchor.classList.add('mm-native-composer-replaced');
      anchor.after(actionPanel);
    }
    return !!next;
  }

  return {sync, dispose() {
    sync(false);
    for (const name of events) doc.removeEventListener(name, stop, true);
  }};
}
