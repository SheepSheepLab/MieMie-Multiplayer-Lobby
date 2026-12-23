const nativeButtons = '#send_but, #option_regenerate, #option_continue, #mes_continue, #mes_impersonate, #chat .swipe_left, #chat .swipe_right, #chat .mes_img_swipe_left, #chat .mes_img_swipe_right, #chat .mes_create_branch, #chat .mes_create_bookmark, #option_new_bookmark';
const swipePickerControls = '#chat .swipes-counter, #chat .mes_swipe_picker';
const openingFloor = '#chat > .mes[mesid="0"]';

export function createChatComposerLock(doc: Document, actionPanel: HTMLElement, ownsChat: () => boolean = () => true,
  requestBranch?: (control:HTMLElement, floor:number) => void) {
  let input: HTMLTextAreaElement | null = null;
  let replaced: HTMLElement | null = null;
  let host=false;
  let readOpening:(()=>{canAdvance:boolean}|null)|undefined;
  let originalReadOnly = false;
  let disposed=false;
  const stop = (event: Event) => {
    if (!input) return;
    // The native chat can already have changed while a UI refresh is pending.
    if (!input.isConnected || !ownsChat()) { sync(false); return; }
    const target = event.target && 'closest' in event.target ? event.target as Element : null;
    const nativeGesture=(event.type==='swiped-left'||event.type==='swiped-right')&&target?.closest('#sheld');
    if(nativeGesture){
      // Tavern forwards a touch gesture through jQuery.trigger('click'), which
      // bypasses native click capture. Apply the same ownership rule up front.
      const swipe=host&&doc.querySelector(openingFloor+'.last_mes')&&readOpening?.();
      if(!swipe||(event.type==='swiped-left'&&!swipe.canAdvance)){
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    const form = input.closest('#send_form');
    const keyboard = event.type === 'keydown' ? event as KeyboardEvent : null;
    const key = keyboard?.key ?? '';
    const shortcut = keyboard && ['ArrowLeft', 'ArrowRight'].includes(key)
      && !keyboard.isComposing && !keyboard.shiftKey && !keyboard.ctrlKey && !keyboard.altKey && !keyboard.metaKey
      && !input.value && !doc.querySelector('#curEditTextarea,dialog[open]') && !doc.body.classList.contains('nGY2_body_scrollbar')
      && !target?.closest('input, textarea, select, video, [contenteditable], .mm-lobby');
    if(host&&shortcut){
      // Only the actual conversation owns the host opening. Other widgets can reuse the arrow classes.
      const left=key==='ArrowLeft';
      const arrows=doc.querySelectorAll(left?'#chat .swipe_left':'#chat .swipe_right');
      const floor=arrows[arrows.length-1]?.closest(openingFloor);
      const swipe=floor?.classList.contains('last_mes')&&readOpening?.();
      if(swipe&&(left||swipe.canAdvance))return;
    }
    const opensSwipePicker = target?.closest(swipePickerControls) &&
      (['click', 'touchstart', 'contextmenu'].includes(event.type) || [' ', 'Enter'].includes(key));
    const opening=target?.closest(openingFloor);
    if(host&&!shortcut&&opening&&target?.closest('.swipe_left,.swipe_right,'+swipePickerControls)){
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
      // Use the existing message menu only for a real room reply. The normal
      // one-player branch handler must never run alongside the team vote.
      const branch=event.type==='click'&&target?.closest<HTMLElement>('#chat > .mes[mesid] .mes_create_branch');
      if(branch&&!branch.closest('.mes_text')){
        const floor=Number(branch.closest('.mes')!.getAttribute('mesid'));
        if(Number.isInteger(floor)&&floor>=0)requestBranch?.(branch,floor);
      }
    }
  };

  const events = ['click', 'submit', 'keydown', 'touchstart', 'contextmenu', 'swiped-left', 'swiped-right'];
  for (const name of events) doc.addEventListener(name, stop, {capture:true,passive:false});

  function sync(locked: boolean,isHost=false,opening?:()=>{canAdvance:boolean}|null) {
    if(disposed)return false;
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
    disposed=true;
    for (const name of events) doc.removeEventListener(name, stop, true);
  }};
}
