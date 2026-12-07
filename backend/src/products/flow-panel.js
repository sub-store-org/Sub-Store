import $ from '@/core/app';
import { buildFlowPanel } from '@/utils/flow-panel';

!(async function () {
    $.done(
        await buildFlowPanel(
            typeof $argument != 'undefined' ? $argument : undefined,
        ),
    );
})().catch((e) => {
    $.error(`${e.message ?? e}`);
    $.done({ title: '订阅流量', content: `${e.message ?? e}`, style: 'error' });
});
