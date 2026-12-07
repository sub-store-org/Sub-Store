import { expect } from 'chai';
import { after, before, beforeEach, describe, it } from 'mocha';

import { COLLECTIONS_KEY, SUBS_KEY } from '@/constants';

let $;
let buildFlowPanel;
let originalRead;
let originalInfo;
let originalError;
let state;

const GB = 1024 ** 3;

describe('flow panel', function () {
    before(function () {
        ({ default: $ } = require('@/core/app'));
        ({ buildFlowPanel } = require('@/utils/flow-panel'));
        originalRead = $.read.bind($);
        originalInfo = $.info.bind($);
        originalError = $.error.bind($);
    });

    after(function () {
        $.read = originalRead;
        $.info = originalInfo;
        $.error = originalError;
    });

    beforeEach(function () {
        state = {
            [SUBS_KEY]: [
                {
                    name: 'a',
                    source: 'local',
                    content: '',
                    subUserinfo: `upload=${GB}; download=${GB}; total=${
                        10 * GB
                    }; expire=1893456000`,
                },
                {
                    name: 'b',
                    displayName: 'Bee',
                    source: 'local',
                    content: '',
                    subUserinfo: `upload=0; download=${2 * GB}; total=${
                        4 * GB
                    }`,
                },
                { name: 'c', source: 'local', content: '' },
            ],
            [COLLECTIONS_KEY]: [{ name: 'col', subscriptions: ['b', 'a'] }],
        };
        $.read = (key) => state[key] || [];
        $.info = () => {};
        $.error = () => {};
    });

    it('lists every subscription that has flow info by default', async function () {
        const panel = await buildFlowPanel();
        expect(panel.style).to.equal('info');
        expect(panel.content.split('\n')).to.deep.equal([
            'a: 已用 2GB / 10GB  剩余 8GB  到期 2030-01-01',
            'Bee: 已用 2GB / 4GB  剩余 2GB',
        ]);
    });

    it('follows the order of the sub argument and reports missing flow info', async function () {
        const panel = await buildFlowPanel('sub=c,b&title=Flow');
        expect(panel.title).to.equal('Flow');
        expect(panel.content.split('\n')).to.deep.equal([
            'c: 无流量信息',
            'Bee: 已用 2GB / 4GB  剩余 2GB',
        ]);
    });

    it('expands collections into their subscriptions', async function () {
        const panel = await buildFlowPanel('col=col');
        expect(
            panel.content.split('\n').map((l) => l.split(':')[0]),
        ).to.deep.equal(['Bee', 'a']);
    });
});
