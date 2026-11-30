/**
 * Preferences view for the shared installer. It owns DOM nodes/subscriptions,
 * never downloads or inference sessions. Closing Settings leaves a deliberate
 * download running, and reopening immediately displays its current progress.
 */
export class SpeechModelsView {
 constructor(document, service) {
  this.document = document; this.service = service; this.rows = new Map();
  const container = document.getElementById('speech-model-downloads');
  for (const model of service.store.catalog) {
   const row = document.createElementNS('http://www.w3.org/1999/xhtml', 'tr');
   const name = this.element('th', model.label); name.scope = 'row';
   const size = this.element('td', `${Math.ceil(model.downloads.reduce((n,d) => n+d.size,0)/1048576)} MB`);
   const status = this.element('td', 'Checking…');
   const action = this.element('td'); const button = this.element('button', 'Download');
   button.type = 'button'; button.setAttribute('aria-label', `Download ${model.label}`);
   button.addEventListener('click', () => this.act(model.id).catch(error => { status.textContent = error.message; }));
   action.append(button); row.append(name, size, status, action); container.append(row);
   this.rows.set(model.id, { button, status, label:model.label });
  }
  this.unsubscribe = service.store.subscribe(id => this.render(id));
  for (const id of this.rows.keys()) this.render(id);
 }
 /** Use XHTML text nodes rather than XUL label attributes, so labels always render. */
 element(tag, text = '') {
  const node = this.document.createElementNS('http://www.w3.org/1999/xhtml', tag);
  node.textContent = text; node.style.padding = '8px'; node.style.textAlign = 'start'; return node;
 }
 /** Stable row nodes preserve focus while progress notifications update text. */
 render(id) {
  const { status, button, label } = this.rows.get(id);
  const value = this.service.store.status(id);
  const busy = ['downloading','verifying'].includes(value.state);
  const text = value.state === 'installed' ? (value.inUse ? 'Installed · close readers to remove' : 'Installed · available offline')
   : value.state === 'downloading' ? `Downloading ${Math.floor(100*value.received/value.total)}%`
   : value.state === 'verifying' ? 'Verifying download…'
   : value.state === 'error' ? value.error : value.state === 'removing' ? 'Removing…' : 'Not installed';
  status.textContent = text;
  button.textContent = busy ? 'Cancel' : value.state === 'installed' ? 'Remove' : value.state === 'error' ? 'Retry' : 'Download';
  button.setAttribute('aria-label', `${button.textContent} ${label}`);
  button.disabled = value.state === 'removing' || value.inUse;
 }
 /** Delegate intent to the store; cancellation is an expected outcome, not an alert. */
 async act(id) {
  const store = this.service.store, state = store.status(id).state;
  if (['downloading','verifying'].includes(state)) { store.cancel(id); return; }
  try { if (state === 'installed') await store.remove(id); else await store.install(id); }
  catch (error) { if (error.name !== 'AbortError') throw error; }
 }
 /** Idempotent cleanup prevents detached windows receiving future progress events. */
 destroy() { this.unsubscribe?.(); this.unsubscribe = null; }
}
