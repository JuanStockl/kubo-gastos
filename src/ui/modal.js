/* Kubo Modal / Bottom Sheet, Confirm Dialog & Toast Notifications */

import { escapeHtml } from '../core/format.js';

/**
 * Append string HTML or DOM Node(s) into a target element.
 */
function mountContent(target, content) {
  if (content == null) return;
  if (typeof content === 'string') {
    target.innerHTML = content;
  } else if (content instanceof Node) {
    target.appendChild(content);
  } else if (Array.isArray(content)) {
    for (const item of content) mountContent(target, item);
  }
}

/**
 * Open a native <dialog> bottom sheet (mobile) / centered modal (desktop).
 * @param {{ title?: string, body?: string|Node, footer?: string|Node, onClose?: Function, className?: string }} opts
 * @returns {{ dialog: HTMLDialogElement, close: () => void }}
 */
export function openSheet({
  title = '',
  body = '',
  footer = null,
  onClose = null,
  className = '',
} = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = `kubo-sheet ${className}`.trim();
  dialog.setAttribute('aria-modal', 'true');

  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  dialog.appendChild(handle);

  const header = document.createElement('div');
  header.className = 'sheet-header';
  const titleEl = document.createElement('h2');
  titleEl.className = 'sheet-title truncate';
  titleEl.textContent = title;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-ghost btn-icon';
  closeBtn.setAttribute('aria-label', 'Cerrar');
  closeBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  header.appendChild(titleEl);
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'sheet-body';
  mountContent(bodyEl, body);
  dialog.appendChild(bodyEl);

  if (footer !== null && footer !== undefined && footer !== '') {
    const footerEl = document.createElement('div');
    footerEl.className = 'sheet-footer';
    mountContent(footerEl, footer);
    dialog.appendChild(footerEl);
  }

  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    dialog.remove();
    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch (err) {
        console.error('[modal] onClose error:', err);
      }
    }
  }

  function close() {
    if (closed) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      cleanup();
    }
  }

  closeBtn.addEventListener('click', close);

  dialog.addEventListener('close', cleanup);

  // Close when clicking the backdrop outside the dialog rect
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) close();
    }
  });

  document.body.appendChild(dialog);
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }

  return { dialog, close };
}

/**
 * Show a confirmation modal dialog returning Promise<boolean>.
 */
export function confirmDialog({
  title = 'Confirmar acción',
  message = '¿Estás seguro?',
  confirmText = 'Confirmar',
  cancelText = 'Cancelar',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (val) => {
      if (resolved) return;
      resolved = true;
      resolve(val);
    };

    const body = `<p style="color:var(--text-secondary);line-height:1.5;">${escapeHtml(message)}</p>`;
    const footerWrap = document.createElement('div');
    footerWrap.className = 'row';
    footerWrap.style.width = '100%';
    footerWrap.style.justifyContent = 'flex-end';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-ghost';
    cancelBtn.textContent = cancelText;

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    okBtn.textContent = confirmText;

    footerWrap.appendChild(cancelBtn);
    footerWrap.appendChild(okBtn);

    const sheet = openSheet({
      title,
      body,
      footer: footerWrap,
      onClose: () => finish(false),
    });

    cancelBtn.addEventListener('click', () => {
      finish(false);
      sheet.close();
    });

    okBtn.addEventListener('click', () => {
      finish(true);
      sheet.close();
    });
  });
}

/**
 * Display a non-blocking toast message.
 * @param {string} message
 * @param {'info'|'success'|'warning'|'error'} [type='info']
 * @param {number} [duration=3200]
 */
export function showToast(message, type = 'info', duration = 3200) {
  let container = document.getElementById('kubo-toasts');
  if (!container) {
    container = document.createElement('div');
    container.id = 'kubo-toasts';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = String(message || '');
  container.appendChild(toast);

  const timer = setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => toast.remove(), 200);
  }, Math.max(800, Number(duration) || 3200));

  toast.addEventListener('click', () => {
    clearTimeout(timer);
    toast.remove();
  });
}
