import { expect } from 'chai';
import { after, before, beforeEach, describe, it } from 'mocha';

import { COLLECTIONS_KEY, SETTINGS_KEY, SUBS_KEY } from '@/constants';

let $;
let fetchFlowInfo;
let render;
let renderTemplate;
let originalRead;
let originalInfo;
let originalError;
let state;

const GB = 1024 ** 3;

describe('flow info', function () {
    before(function () {
        ({ default: $ } = require('@/core/app'));
        ({ fetchFlowInfo } = require('@/utils/flow-info'));
        render = require('@/utils/flow-info-render');
        ({ renderTemplate } = require('@/utils/flow-info-template'));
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
                    }; plan_name=Pro`,
                },
                { name: 'c', source: 'local', content: '' },
                { name: 'd', source: 'remote', url: 'not-a-url' },
                { name: 'e', source: 'local', content: '', noFlow: true },
            ],
            [COLLECTIONS_KEY]: [{ name: 'col', subscriptions: ['b', 'a'] }],
        };
        $.read = (key) => state[key] || [];
        $.info = () => {};
        $.error = () => {};
    });

    describe('fetchFlowInfo', function () {
        it('returns parsed flow info of a local subscription', async function () {
            const flow = await fetchFlowInfo('a');
            expect(flow.total).to.equal(10 * GB);
            expect(flow.usage).to.deep.equal({ upload: GB, download: GB });
            expect(flow.expires).to.equal(1893456000);
        });

        it('throws 404 for a missing subscription', async function () {
            const error = await fetchFlowInfo('missing').catch((e) => e);
            expect(error.code).to.equal('RESOURCE_NOT_FOUND');
            expect(error.statusCode).to.equal(404);
        });

        it('throws NO_FLOW_INFO with 400 for disabled subscriptions', async function () {
            const error = await fetchFlowInfo('e').catch((e) => e);
            expect(error.code).to.equal('NO_FLOW_INFO');
            expect(error.statusCode).to.equal(400);
        });

        it('throws NO_FLOW_INFO without status for local subscriptions without info', async function () {
            const error = await fetchFlowInfo('c').catch((e) => e);
            expect(error.code).to.equal('NO_FLOW_INFO');
            expect(error.statusCode).to.equal(undefined);
        });
    });

    describe('renderTemplate', function () {
        it('replaces variables and drops conditional segments with empty variables', function () {
            expect(
                renderTemplate('{name}:[ {a}][ {b}] {missing}!', {
                    name: 'x',
                    a: 1,
                    b: '',
                }),
            ).to.equal('x: 1 !');
        });

        it('supports escapes and new lines', function () {
            expect(renderTemplate('\\[{v}\\]\\n\\{v\\}', { v: 1 })).to.equal(
                '[1]\n{v}',
            );
        });

        it('keeps text of an unclosed segment', function () {
            expect(renderTemplate('a [b {v}', { v: 1 })).to.equal('a [b 1');
        });
    });

    describe('buildFlowInfoOutput', function () {
        it('lists every subscription that has flow info by default', async function () {
            const output = await render.buildFlowInfoOutput();
            expect(output.style).to.equal('info');
            expect(output.title).to.equal('订阅流量');
            expect(output.content.split('\n')).to.deep.equal([
                'a: 已用 2GB / 10GB  剩余 8GB  到期 2030-01-01',
                'Bee: 已用 2GB / 4GB  剩余 2GB',
            ]);
        });

        it('follows the order of the sub argument and reports missing flow info', async function () {
            const output = await render.buildFlowInfoOutput(
                'sub=c,b&title=Flow',
            );
            expect(output.title).to.equal('Flow');
            expect(output.content.split('\n')).to.deep.equal([
                'c: 无流量信息',
                'Bee: 已用 2GB / 4GB  剩余 2GB',
            ]);
        });

        it('expands collections into their subscriptions', async function () {
            const output = await render.buildFlowInfoOutput('col=col');
            expect(
                output.content.split('\n').map((l) => l.split(':')[0]),
            ).to.deep.equal(['Bee', 'a']);
        });

        it('uses the backend request concurrency and timeout settings', async function () {
            const names = ['first', 'second', 'third', 'fourth', 'fifth'];
            state[SUBS_KEY] = names.map((name) => ({
                name,
                source: 'remote',
                url: `https://example.test/panel-settings/${name}`,
            }));
            const settings = {
                backendRequestConcurrency: 4,
                defaultTimeout: 1250,
            };
            state[SETTINGS_KEY] = settings;

            const openApi = require('@/vendor/open-api');
            const originalHTTP = openApi.HTTP;
            const originalWrite = $.write;
            let active = 0;
            let peak = 0;
            const requestTimeouts = [];

            $.write = () => {};
            openApi.HTTP = () => ({
                head: async ({ timeout }) => {
                    requestTimeouts.push(timeout);
                    active += 1;
                    peak = Math.max(peak, active);
                    await new Promise((resolve) => setImmediate(resolve));
                    active -= 1;
                    return {
                        headers: {
                            'subscription-userinfo':
                                'upload=1; download=2; total=10',
                        },
                    };
                },
            });
            try {
                const output = await render.buildFlowInfoOutput({
                    target: 'json',
                });
                expect(peak).to.equal(settings.backendRequestConcurrency);
                expect(requestTimeouts).to.deep.equal(
                    names.map(() => settings.defaultTimeout),
                );
                expect(
                    output.subscriptions.map((item) => item.rawName),
                ).to.deep.equal(names);
            } finally {
                openApi.HTTP = originalHTTP;
                $.write = originalWrite;
            }
        });

        it('renders custom templates from URL encoded arguments', async function () {
            const line = encodeURIComponent(
                '{index}/{count} {name}[ ({planName})] {percent}%',
            );
            const output = await render.buildFlowInfoOutput(
                `sub=a,b&line=${line}&separator=%20%7C%20&title=${encodeURIComponent(
                    '{count} subs',
                )}`,
            );
            expect(output.title).to.equal('2 subs');
            expect(output.content).to.equal('1/2 a 20% | 2/2 Bee (Pro) 50%');
        });

        it('accepts JSON arguments and presets', async function () {
            const output = await render.buildFlowInfoOutput({
                sub: ['b'],
                preset: 'compact',
            });
            expect(output.content).to.equal('Bee: 剩 2GB · 用 2GB');
        });

        it('uses errorLine for failures other than missing flow info', async function () {
            state[SUBS_KEY].push({
                name: 'f',
                source: 'local',
                get noFlow() {
                    throw new Error('boom');
                },
            });
            const output = await render.buildFlowInfoOutput(
                `sub=f,a&errorLine=${encodeURIComponent('{name} ✗ {error}')}`,
            );
            expect(output.content.split('\n')[0]).to.equal('f ✗ boom');
            expect(output.content.split('\n')[1]).to.match(/^a: /);
        });

        it('shows the empty text when nothing is available', async function () {
            state[SUBS_KEY] = [{ name: 'c', source: 'local', content: '' }];
            const output = await render.buildFlowInfoOutput('empty=none');
            expect(output.content).to.equal('none');
        });

        it('renders outputs for every target', async function () {
            const stash = await render.buildFlowInfoOutput(
                'sub=b&target=stash&backgroundColor=%23663399&icon=chart.bar&style=good',
            );
            expect(stash).to.deep.equal({
                title: '订阅流量',
                content: 'Bee: 已用 2GB / 4GB  剩余 2GB',
                icon: 'chart.bar',
                backgroundColor: '#663399',
            });

            const loon = await render.buildFlowInfoOutput({
                sub: 'b,a',
                target: 'loon',
                line: '<{name}>',
            });
            expect(loon).to.deep.equal({
                title: '订阅流量',
                content: '<Bee>\n<a>',
                htmlMessage: '&lt;Bee&gt;<br>&lt;a&gt;',
            });

            const surge = await render.buildFlowInfoOutput(
                'sub=b&target=surge&icon=chart.bar&iconColor=%23ff0000&style=good',
            );
            expect(surge).to.deep.equal({
                title: '订阅流量',
                content: 'Bee: 已用 2GB / 4GB  剩余 2GB',
                style: 'good',
                icon: 'chart.bar',
                'icon-color': '#ff0000',
            });
        });

        it('renders egern and json outputs', async function () {
            const egern = await render.buildFlowInfoOutput(
                'sub=b&target=egern&icon=chart.bar&style=good',
            );
            expect(egern).to.deep.equal({
                title: '订阅流量',
                content: 'Bee: 已用 2GB / 4GB  剩余 2GB',
                style: 'good',
                icon: 'chart.bar',
            });

            const json = await render.buildFlowInfoOutput('sub=b&target=json');
            expect(json.title).to.equal('订阅流量');
            expect(json.content).to.equal('Bee: 已用 2GB / 4GB  剩余 2GB');
            expect(json.subscriptions).to.have.length(1);
            expect(json.subscriptions[0]).to.include({
                name: 'Bee',
                rawName: 'b',
                used: '2GB',
                total: '4GB',
            });
        });

        it('detects the target from the runtime', function () {
            expect(
                render.detectTarget({ isStash: true, isSurge: true }),
            ).to.equal('stash');
            expect(render.detectTarget({ isLoon: true })).to.equal('loon');
            expect(render.detectTarget({ isEgern: true })).to.equal('egern');
            expect(render.detectTarget({ isSurge: true })).to.equal('surge');
        });
    });
});
