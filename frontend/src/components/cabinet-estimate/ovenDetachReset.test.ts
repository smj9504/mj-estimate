import { describe, expect, it } from 'vitest';
import { ovenDetachReset } from './ovenDetachReset';

const oc = (qty = 1) => ({ specialty_type: 'oven_cabinet' as const, qty });
const doc = (qty = 1) => ({ specialty_type: 'double_oven_cabinet' as const, qty });
const b30 = { specialty_type: null, qty: 2 };

describe('ovenDetachReset', () => {
  it('puts a wall oven on the detach & reset list for an oven cabinet, and turns the list on', () => {
    expect(ovenDetachReset([b30, oc()], false, [])).toEqual({
      include_appliance_rr: true,
      appliance_list: [{ type: 'wall_oven', qty: 1 }],
    });
  });

  it('counts one oven for each oven cabinet, a double oven cabinet holding one double oven', () => {
    expect(ovenDetachReset([oc(2), doc()], true, [{ type: 'dishwasher', qty: 1 }])).toEqual({
      appliance_list: [
        { type: 'dishwasher', qty: 1 },
        { type: 'wall_oven', qty: 3 },
      ],
    });
  });

  it('raises a listed wall oven to the count, in its place', () => {
    expect(ovenDetachReset([oc(2)], true, [{ type: 'wall_oven', qty: 1 }, { type: 'range_gas', qty: 1 }])).toEqual({
      appliance_list: [
        { type: 'wall_oven', qty: 2 },
        { type: 'range_gas', qty: 1 },
      ],
    });
  });

  it('only adds: more ovens listed, or all there already, change nothing', () => {
    expect(ovenDetachReset([oc()], true, [{ type: 'wall_oven', qty: 2 }])).toBeNull();
    expect(ovenDetachReset([oc()], true, [{ type: 'wall_oven', qty: 1 }])).toBeNull();
    // No oven cabinet: the list is left as it is, the switch too.
    expect(ovenDetachReset([b30], false, undefined)).toBeNull();
  });

  it('turns the list on when the ovens are already on it', () => {
    expect(ovenDetachReset([oc()], false, [{ type: 'wall_oven', qty: 1 }])).toEqual({ include_appliance_rr: true });
  });
});
