'use strict';
// `update-node.patch` refuses a key it does not read, with the field a typo meant when
// `designFields.suggestField` finds one. When it finds none, the sentence used to run
//   update-node.patch does not read the field "nam" Fields it reads: name, model, lat, lon.
// - the quote and the list were glued together, so the field and the rule it broke read as one
// clause. gh#481 logged it as the cosmetic tail of the stray-field guard (its main claim, that
// add-node/add-span dropped a field on a 200, shipped in PR #482).
//
// The rule asserted here: the refusal names the field, then starts a new sentence (or a " - "
// clause) before the list. Both the suggestion branch and the no-suggestion branch obey it.
const engine = require('../engine');
const { test, assert, done } = require('./harness');

function plantWithOlt() {
  const project = engine.project.createProject('Stray wording', { id: 'p-wording' });
  const added = engine.project.apply(project, {
    op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' }
  });
  assert.ok(!added.error, added.error);
  return added.project;
}

test('a patch key with no close match separates the field from the list it reads', function () {
  const applied = engine.project.apply(plantWithOlt(), {
    op: 'update-node', id: 'n1', patch: { nam: 'x' }
  });
  assert.ok(applied.error, 'a patch field update-node does not read was accepted');
  assert.ok(applied.error.indexOf('"nam"') !== -1, 'the refusal names the key: ' + applied.error);
  // The defect: `"nam" Fields it reads:` - no full stop and no clause dash. Derive the expectation
  // from the sentence itself: whatever follows the closing quote must be ". " or " - ".
  assert.ok(/"nam"(\.\s| - )/.test(applied.error), 'the field and the list run together: ' + applied.error);
  // The list is `UPDATE_NODE_READS`; `ratio` joined it when the ops writer learned the splitter
  // node's echoed figure (a field it could store but never correct was half a writer).
  assert.ok(applied.error.indexOf('name, model, lat, lon, ratio') !== -1,
    'the fields it reads are listed: ' + applied.error);
});

test('a patch key with a close match still suggests it and separates the list', function () {
  const applied = engine.project.apply(plantWithOlt(), {
    op: 'update-node', id: 'n1', patch: { nmae: 'x' }
  });
  assert.ok(applied.error, 'a misspelt patch field was accepted');
  assert.ok(applied.error.indexOf('did you mean "name"') !== -1, applied.error);
  assert.ok(/\?(\s|$)/.test(applied.error), 'the suggestion and the list run together: ' + applied.error);
  // The list is `UPDATE_NODE_READS`; `ratio` joined it when the ops writer learned the splitter
  // node's echoed figure (a field it could store but never correct was half a writer).
  assert.ok(applied.error.indexOf('name, model, lat, lon, ratio') !== -1,
    'the fields it reads are listed: ' + applied.error);
});

done();
