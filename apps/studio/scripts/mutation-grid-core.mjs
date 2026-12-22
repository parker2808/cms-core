// Pure mutation-grid core: one anchored replacement, and a verdict for one killer run.
// Verdict precedence (S2f2b-prK3 Revision 1): timeout, signal or load failure is ERROR;
// any missing, duplicate, skipped, todo, hook-failed or non-assertion killer is ERROR; any ERR_ASSERTION
// failure is KILLED; otherwise SURVIVED. Killer files must be realpaths, as the reporter emits.

const verdict = (name, reason) => ({ verdict: name, reason });

export function applyMutation(text, { find, replace }) {
  if (typeof find !== 'string' || find === '' || typeof replace !== 'string') {
    throw new Error('mutation needs a non-empty find string and a string replace');
  }
  const count = text.split(find).length - 1;
  if (count !== 1 || text.indexOf(find) !== text.lastIndexOf(find)) throw new Error(`mutation anchor found ${count} times or overlaps itself, expected 1`);
  return text.split(find).join(replace);
}

export function classify({ killers, events, timedOut = false, signal = null, loadFailed = false }) {
  if (timedOut || signal || loadFailed) return verdict('ERROR', 'timeout, signal or load failure');
  if (killers.length === 0) return verdict('ERROR', 'no named killers');
  let killed = false;
  for (const { file, name } of killers) {
    const hits = events.filter((event) => event.file === file && event.name === name);
    if (hits.length === 0) return verdict('ERROR', `killer not run: ${name}`);
    if (hits.length > 1) return verdict('ERROR', `killer duplicated: ${name}`);
    const [hit] = hits;
    if (hit.skip || hit.todo) return verdict('ERROR', `killer skipped or todo: ${name}`);
    if (hit.failureType === 'hookFailed') return verdict('ERROR', `killer hook failed: ${name}`);
    if (hit.type === 'test:fail') {
      if (hit.code !== 'ERR_ASSERTION') return verdict('ERROR', `killer failed without assertion: ${name}`);
      killed = true;
    }
  }
  return killed ? verdict('KILLED', 'named killer failed by assertion') : verdict('SURVIVED', 'all named killers passed');
}
