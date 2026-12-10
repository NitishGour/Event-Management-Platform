/* Progressive enhancement only — every form works without JavaScript. */
(function () {
  'use strict';

  /* --- Destructive action confirmation ---------------------------------- */
  document.addEventListener('submit', function (event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const message = form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) {
      event.preventDefault();
    }
  });

  /* --- Copy-to-clipboard links ------------------------------------------ */
  document.addEventListener('click', async function (event) {
    const button = event.target.closest('[data-copy-target]');
    if (!button) return;
    const value = button.getAttribute('data-copy-target');
    const original = button.textContent;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        // Fallback for plain-HTTP origins where the async clipboard is blocked.
        const helper = document.querySelector('[data-copy-source]');
        if (helper) {
          helper.removeAttribute('readonly');
          helper.select();
          document.execCommand('copy');
          helper.setAttribute('readonly', 'readonly');
          window.getSelection().removeAllRanges();
        }
      }
      button.textContent = 'Copied';
    } catch (err) {
      button.textContent = 'Press Ctrl+C';
    }
    setTimeout(function () {
      button.textContent = original;
    }, 1600);
  });

  /* --- Registration-question builder ------------------------------------ */
  const builder = document.getElementById('field-builder');
  const template = document.getElementById('field-row-template');
  const addButton = document.getElementById('add-field');

  if (builder && template && addButton) {
    /** Rename inputs to field_label[0], field_type[0], ... based on row order. */
    function renumber() {
      const rows = builder.querySelectorAll('.field-row');
      rows.forEach(function (row, index) {
        row.querySelectorAll('[data-name]').forEach(function (input) {
          input.name = input.getAttribute('data-name') + '[' + index + ']';
        });
        const badge = row.querySelector('.field-row__num');
        if (badge) badge.textContent = String(index + 1);
      });
      builder.setAttribute('data-next-index', String(rows.length));
    }

    /** The "Options" textarea is only meaningful for dropdown questions. */
    function syncOptions(row) {
      const type = row.querySelector('[data-field-type]');
      const wrap = row.querySelector('[data-options-wrap]');
      if (!type || !wrap) return;
      wrap.style.display = type.value === 'select' ? '' : 'none';
    }

    addButton.addEventListener('click', function () {
      const row = template.content.firstElementChild.cloneNode(true);
      builder.appendChild(row);
      renumber();
      syncOptions(row);
      const input = row.querySelector('input');
      if (input) input.focus();
    });

    builder.addEventListener('click', function (event) {
      if (!event.target.closest('[data-remove-field]')) return;
      const row = event.target.closest('.field-row');
      if (row) row.remove();
      renumber();
    });

    builder.addEventListener('change', function (event) {
      if (event.target.matches('[data-field-type]')) {
        syncOptions(event.target.closest('.field-row'));
      }
    });

    builder.querySelectorAll('.field-row').forEach(syncOptions);
    renumber();
  }
})();
