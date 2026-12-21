import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventView } from '../api/types.js';
import {
  calendarChannelIds,
  destinationChannel,
  destinationChannelLabel,
} from './event-channels.js';

const routes = { events: '100', community: '300' };

test('every Guild event, flash or organized, CTA or not, routes to the guild channel', () => {
  for (const event_kind of ['flash', 'organized'] as const) {
    for (const call_to_arms of [false, true]) {
      const event: Pick<EventView, 'audience' | 'event_kind' | 'call_to_arms'> = {
        audience: 'guild',
        event_kind,
        call_to_arms,
      };
      assert.equal(destinationChannel(event, routes), '100', `${event_kind}/${call_to_arms}`);
    }
  }
  // A backend that predates the audience reports none: that is a Guild event.
  assert.equal(destinationChannel({}, routes), '100');
});

test('Community events route only to the Community channel, never as fallback', () => {
  assert.equal(destinationChannel({ audience: 'community' }, routes), '300');
  assert.equal(destinationChannel({ audience: 'community' }, { ...routes, community: null }), null);
  assert.equal(destinationChannel({ audience: 'guild' }, { ...routes, events: null }), null);
});

test('labels name the audience and calendars only use the guild channel', () => {
  assert.equal(
    destinationChannelLabel({ audience: 'community', event_kind: 'flash', call_to_arms: false }),
    'Community flash mass',
  );
  assert.equal(
    destinationChannelLabel({ audience: 'guild', event_kind: 'organized', call_to_arms: true }),
    'Guild Call to Arms (priority)',
  );
  assert.equal(destinationChannelLabel({ event_kind: 'organized', call_to_arms: false }), 'Guild event');
  assert.deepEqual(calendarChannelIds(routes), ['100']);
  assert.deepEqual(calendarChannelIds({ events: null, community: '300' }), []);
});
