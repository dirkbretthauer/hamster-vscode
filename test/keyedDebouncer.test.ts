import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';

const { createKeyedDebouncer } = loadHostModule<typeof import('../src/utils.ts')>('src/utils.ts');

test('a burst of changes to one document updates it once, with the last value', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const updates: string[] = [];
    const debouncer = createKeyedDebouncer(300, (value: string) => updates.push(value));
    debouncer.schedule('a.ham', 'v1');
    t.mock.timers.tick(200);
    debouncer.schedule('a.ham', 'v2');
    t.mock.timers.tick(200);
    assert.deepEqual(updates, [], 'the second change restarts the wait');
    t.mock.timers.tick(100);
    assert.deepEqual(updates, ['v2']);
});

test('changes to another document do not delay or drop a pending update', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const updates: string[] = [];
    const debouncer = createKeyedDebouncer(300, (value: string) => updates.push(value));
    debouncer.schedule('a.ham', 'a');
    t.mock.timers.tick(200);
    debouncer.schedule('b.ham', 'b');
    t.mock.timers.tick(100);
    assert.deepEqual(updates, ['a']);
    t.mock.timers.tick(200);
    assert.deepEqual(updates, ['a', 'b']);
});

test('dispose cancels pending updates', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const updates: string[] = [];
    const debouncer = createKeyedDebouncer(300, (value: string) => updates.push(value));
    debouncer.schedule('a.ham', 'a');
    debouncer.dispose();
    t.mock.timers.tick(1000);
    assert.deepEqual(updates, []);
});
