import {closeLobbyModal,showLobbyModal} from './presentation/lobby-modal';
import {createDialogMotion} from './presentation/dialog-motion';
import {createRoomOverlay} from './room-overlay';
import {actionDock} from './action-dock';

type Question = {title: string; description: string; confirm: string; danger?: boolean};

export function createLobbyConfirmation(doc: Document) {
  const dialog = doc.createElement('dialog');
  dialog.className = 'mm-lobby mm-confirmation';
  dialog.setAttribute('aria-labelledby', 'mm-confirm-title');
  dialog.setAttribute('aria-describedby', 'mm-confirm-description');
  dialog.innerHTML = `
    <div class="mm-confirm-card mm-lobby-dock-surface">
      <h2 id="mm-confirm-title"></h2>
      <p id="mm-confirm-description"></p>
      ${actionDock(`<button type="button" data-confirm-cancel class="mm-lobby-dock-back">取消</button>
        <button type="button" data-confirm-accept class="primary"></button>`)}
    </div>`;
  doc.body.append(dialog);
  const motion = createDialogMotion(dialog);
  const title = dialog.querySelector<HTMLElement>('#mm-confirm-title')!;
  const description = dialog.querySelector<HTMLElement>('#mm-confirm-description')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('[data-confirm-cancel]')!;
  const accept = dialog.querySelector<HTMLButtonElement>('[data-confirm-accept]')!;
  let complete: ((accepted: boolean) => void) | undefined;
  let origin: HTMLElement | undefined;
  let page: ReturnType<typeof createRoomOverlay> | undefined;

  function resolve(accepted: boolean) {
    const finish = complete;
    if (!finish) return false;
    complete = undefined;
    motion.reset();
    if (page) {
      dialog.removeAttribute('open');
      dialog.classList.remove('mm-confirmation-inline');
      doc.body.append(dialog);
      page.dispose();
      page = undefined;
    } else closeLobbyModal(dialog);
    if (origin?.isConnected) origin.focus({preventScroll: true});
    origin = undefined;
    finish(accepted);
    return true;
  }
  cancel.addEventListener('click', () => motion.exit(() => resolve(false)));
  accept.addEventListener('click', () => motion.exit(() => resolve(true)));
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    motion.exit(() => resolve(false));
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) resolve(false);
  });

  return {
    ask(question: Question, trigger?: HTMLElement) {
      if (dialog.open) return Promise.resolve(false);
      title.textContent = question.title;
      description.textContent = question.description;
      accept.textContent = question.confirm;
      accept.classList.toggle('danger', !!question.danger);
      origin = trigger;
      const view=trigger?.closest<HTMLElement>('.mm-room-page-view,.mm-frame');
      if (view?.parentElement && trigger) {
        page=createRoomOverlay(view.parentElement,view,'mm-confirmation-page','mm-confirm-title');
        dialog.classList.add('mm-confirmation-inline');
        dialog.setAttribute('open','');
        page.sheet.append(dialog);
        page.open(trigger);
      } else {
        showLobbyModal(dialog);
        motion.enter();
      }
      cancel.focus({preventScroll: true});
      return new Promise<boolean>(finish => { complete = finish; });
    },
    cancel: () => resolve(false),
    dispose() {
      resolve(false);
      dialog.remove();
    },
  };
}
