import { Buffer } from 'buffer';

// https://github.com/enfein/mieru/blob/v3.39.0/pkg/appctl/proto/base.proto#L133
const twoVarintFields = { 1: 'varint', 2: 'varint' };
const trafficPatternFields = {
    ...twoVarintFields,
    3: twoVarintFields, // TCPFragment
    4: { ...twoVarintFields, 3: 'varint', 4: 'varint', 5: 'string' }, // NoncePattern
    5: twoVarintFields, // PaddingPattern
    6: twoVarintFields, // LowEntropyPattern
};

function invalidProtobuf(detail) {
    return new Error(`Invalid Loon Mieru traffic-pattern Protobuf: ${detail}`);
}

function validateMessage(bytes, fields) {
    let offset = 0;
    const groups = [];

    function readVarint() {
        // Tags and lengths are bounded before use. Scalar values are skipped.
        let value = 0;
        for (let index = 0; index < 10 && offset < bytes.length; index++) {
            const byte = bytes[offset++];
            if (index === 9 && byte > 1) break;
            value += (byte & 0x7f) * 2 ** (index * 7);
            if (byte < 0x80) return value;
        }
        throw invalidProtobuf('truncated or overflowing varint');
    }

    while (offset < bytes.length) {
        const tag = readVarint();
        if (tag < 8 || tag > 0xffffffff) {
            throw invalidProtobuf('invalid field number');
        }
        const fieldNumber = tag >>> 3;
        const wireType = tag & 7;
        const field = groups.length ? undefined : fields[fieldNumber];
        if (field !== undefined && wireType !== (field === 'varint' ? 0 : 2)) {
            throw invalidProtobuf(
                `unexpected wire type for field ${fieldNumber}`,
            );
        }

        switch (wireType) {
            case 0:
                readVarint();
                break;
            case 1:
                offset += 8;
                break;
            case 2: {
                const length = readVarint();
                const end = offset + length;
                if (end > bytes.length) {
                    throw invalidProtobuf('truncated length-delimited field');
                }
                if (field !== undefined) {
                    const value = bytes.subarray(offset, end);
                    if (field === 'string') {
                        const text = value.toString('utf8');
                        if (!value.equals(Buffer.from(text, 'utf8'))) {
                            throw invalidProtobuf('invalid UTF-8 string');
                        }
                    } else {
                        validateMessage(value, field);
                    }
                }
                offset = end;
                break;
            }
            case 3:
                groups.push(fieldNumber);
                break;
            case 4:
                if (groups.pop() !== fieldNumber) {
                    throw invalidProtobuf('mismatched end group');
                }
                break;
            case 5:
                offset += 4;
                break;
            default:
                throw invalidProtobuf('invalid wire type');
        }
        if (offset > bytes.length) {
            throw invalidProtobuf('truncated fixed-width field');
        }
    }

    if (groups.length) throw invalidProtobuf('unterminated group');
}

export function validateMieruTrafficPattern(value) {
    const bytes =
        typeof value === 'string' ? Buffer.from(value, 'base64') : undefined;
    if (!bytes || bytes.toString('base64') !== value) {
        throw new Error('Loon Mieru traffic-pattern must be standard Base64');
    }
    validateMessage(bytes, trafficPatternFields);
}
