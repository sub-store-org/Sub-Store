import $ from '@/core/app';
import { buildFlowInfoOutput, detectTarget } from '@/utils/flow-info-render';

!(async function () {
    $.done(
        await buildFlowInfoOutput(
            // eslint-disable-next-line no-undef
            typeof $argument != 'undefined' ? $argument : undefined,
        ),
    );
})().catch((e) => {
    const message = `${e?.message ?? e}`;
    $.error(message);
    const output = { title: '订阅流量', content: message };
    if (detectTarget() === 'surge') output.style = 'error';
    $.done(output);
});
