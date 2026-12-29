// Tests for the Curve label matching: node --experimental-strip-types tools/test-curve-labels.mjs
import assert from 'node:assert/strict';
import { matchLabel, historyCategory } from '../supabase/functions/pal-curve-ingest/logic.ts';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };
const L = (name, category) => ({ name, category });
t('exact and prefix', () => { assert.equal(matchLabel('Tesco', [L('Tesco', 'weekly')]).category, 'weekly'); assert.equal(matchLabel('TESCO STORES 2231', [L('Tesco', 'weekly')]).category, 'weekly'); });
t('alias', () => assert.equal(matchLabel('Marks & Spencer', [L('M&S', 'weekly')]).category, 'weekly'));
t('changed category is used', () => assert.equal(matchLabel('Boots', [L('Boots', 'other')]).category, 'other'));
t('longer saved name matches', () => assert.equal(matchLabel('Tesco', [L('Tesco Extra', 'weekly')]).category, 'weekly'));
t('label without category falls through', () => { const m = matchLabel('Aldi', [L('Aldi', undefined)]); assert.equal(m.category, 'other'); assert.equal(m.from, 'none'); });
t('longest name wins', () => assert.equal(matchLabel('Shell Garage', [L('Shell', 'travel'), L('Shell Garage', 'other')]).category, 'other'));
const R = (label, category, extra = {}) => ({ label, category, type: 'outgoing', ...extra });
t('history majority', () => assert.deepEqual(historyCategory('Aldi', [R('Aldi', 'weekly'), R('Aldi', 'weekly'), R('Aldi', 'other')]), { label: 'Aldi', category: 'weekly' }));
t('history needs two rows', () => assert.equal(historyCategory('Aldi', [R('Aldi', 'weekly')]), null));
t('history needs 60% agreement', () => assert.equal(historyCategory('Aldi', [R('Aldi', 'weekly'), R('Aldi', 'other')]), null));
t('history ignores income, deleted, other shops', () => assert.equal(historyCategory('Aldi', [R('Aldi', 'weekly', { type: 'income' }), R('Aldi', 'weekly', { _deleted: true }), R('Lidl', 'weekly'), R('Lidl', 'weekly')]), null));
console.log(n + ' tests passed');
