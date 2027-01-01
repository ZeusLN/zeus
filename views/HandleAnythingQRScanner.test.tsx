jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Header: 'Header' }));
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/QRCodeScanner', () => 'QRCodeScanner');
jest.mock('../stores/Stores', () => ({ nodeInfoStore: {} }));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#000000' }));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/handleAnything', () => jest.fn());

import * as React from 'react';
import { Alert } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { UR, UREncoder } from '@ngraveio/bc-ur';
import { CryptoPSBT } from '@keystonehq/bc-ur-registry';
import HandleAnythingQRScanner from './HandleAnythingQRScanner';
import handleAnything from '../utils/handleAnything';
import { FileType, splitQRs } from '../utils/BbqrUtils';
import { walletrpc } from '../proto/lightning';

const mockHandleAnything = handleAnything as jest.Mock;

// BIP84 test vector account 0 ("abandon ... about"), master fingerprint
// 73C5DA0A, encoded as a single-part crypto-account UR (BCR-2020-015).
const ZPUB =
    'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const CRYPTO_ACCOUNT_UR =
    'ur:crypto-account/oeadcyjksktnbkaolytaadmwtaaddloxaxhdclaojoknidzcpssajtptrpfrcecfkkamykjtvtcsbtbdtkcfiyvyoetneeykwfnbnyndaahdcxgegunbpyclrhuomdlnnsglmooyhscfglaxrtwsfhykadgeswmowkeosskoghmhztamtaaddyotadlncsghykaeykaeykaocyjksktnbkaxaxaycykbwfdnuymnoyoldn';

// Multi-account export from the bc-ur-registry test suite (BCR-2020-015
// crypto-account, master fingerprint 37B5EED4, six output descriptors),
// split into two animated frames.
const SPEC_ACCOUNT_FRAMES = [
    'ur:crypto-account/1-2/lpadaocfaohpcygdaogykbhkaddmoeadcyemrewytyaolnta' +
        'admutaaddloxaxhdclaxwmfmdeiamecsdsemgtvsjzcncygrkowtrontzschgezokstswk' +
        'kscfmklrtauteyaahdcxiehfonurdppfyntapejpproypegrdawkgmaewejlsfdtsrfybd' +
        'ehcaflmtrlbdhpamtaaddyoyadlncsdwykaeykaeykaycynlytsnyltaadmhtaadmwtaad' +
        'dloxaxhdclaostvelfemdyynwydwyaievosrgmambklovabdgypdglldvespsthysadamh' +
        'pmjeinaahdcxntdllnaaeykoytdacygegwhgjsiyonpywmcmrpwphsvodsrerozsbyaxlu' +
        'zcoxdpamtaaddyoyadlncsehykaeykaeykaycypdbskeuytaadmwtaaddloxaxhdclaxzc' +
        'fxeegdrpmogrgwkbzctlttweadkiengrwlhtprremouoluutqdpfbncedkynfhaahdcxjp' +
        'wevdeogthttkmeswzcolcpsaahcfnshkhtehytclmnteatmoteadtlwynnftloamtaaddy' +
        'oyadlncsghykaeykaeykaycyadgsdacn',
    'ur:crypto-account/2-2/lpaoaocfaohpcygdaogykbhkaddmbthlvytstaadmhtaaddl' +
        'oxaxhdclaxhhsnhdrpftdwuocntilydibehnecmovdfekpjkclcslasbhkpawsaddmcmmn' +
        'ahnyaahdcxlotedtndfymyltclhlmtpfsadscnhtztaolbnnkistaedegwfmmedreetnwm' +
        'cycnamtaaddyoyadlfcsdpykaycyemrewytytaadmhtaadmetaaddloxaxhdclaxdwkswm' +
        'ztpytnswtsecnblfbayajkdldeclqzzolrsnhljedsgminetytbnahatbyaahdcxkkguws' +
        'vyimjkvwteytwztyswvendtpmncpasfrrylprnhtkblndrgrmkoyjtbkrpamtaaddyoyad' +
        'locsdyykaeykaeykadykaycyhkrpnddrtaadmetaaddloxaxhdclaohnhffmvsbndslrfg' +
        'clpfjejyatbdpebacnzokotofxntaoemvskpaowmryfnotfgaahdcxdlnbvecentssfsss' +
        'gylnhkrstoytecrdlyadrekirfaybglahltalsrfcaeerobwamtaaddyoyadlocsdyykae' +
        'ykaeykaoykaycyhkrpnddraejnfeptoy'
];

// `bytes` UR carrying the UTF-8 string "hello from a UR".
const BYTES_UR = 'ur:bytes/gwisihjzjzjlcxiyjpjljncxhscxgogmsfoyrsrl';

// crypto-account UR whose CBOR payload is an empty map.
const MALFORMED_ACCOUNT_UR = 'ur:crypto-account/nbaatygsih';

// A signed-input PSBT, long enough to need several animated frames.
const PSBT_BASE64 =
    'cHNidP8BAHUCAAAAASaBcTce3/KF6Tet7qSze3gADAVmy7OtZGQXE8pCFxv2AAAAAAD+////AtPf9QUAAAAAGXapFNDFmQPFusKGh2DpD9UhpGZap2UgiKwA4fUFAAAAABepFDVF5uM7gyxHBQ8k0+65PJwDlIvHh7MuEwAAAQD9pQEBAAAAAAECiaPHHqtNIOA3G7ukzGmPopXJRjr6Ljl/hTPMti+VZ+UBAAAAFxYAFL4Y0VKpsBIDna89p95PUzSe7LmF/////4b4qkOnHf8USIk6UwpyN+9rRgi7st0tAXHmOuxqSJC0AQAAABcWABT+Pp7xp0XpdNkCxDVZQ6vLNL1TU/////8CAMLrCwAAAAAZdqkUhc/xCX/Z4Ai7NK9wnGIZeziXikiIrHL++E4sAAAAF6kUM5cluiHv1irHU6m80GfWx6ajnQWHAkcwRAIgJxK+IuAnDzlPVoMR3HyppolwuAJf3TskAinwf4pfOiQCIAGLONfc0xTnNMkna9b7QPZzMlvEuqFEyADS8vAtsnZcASED0uFWdJQbrUqZY3LLh+GFbTZSYG2YVi/jnF6efkE/IQUCSDBFAiEA0SuFLYXc2WHS9fSrZgZU327tzHlMDDPOXMMJ/7X85Y0CIGczio4OFyXBl/saiK9Z9R5E5CVbIBZ8hoQDHAXR8lkqASECI7cr7vCWXRC+B3jv7NYfysb3mk6haTkzgHNEZPhPKrMAAAAAAAAA';
const PSBT_BYTES = Buffer.from(PSBT_BASE64, 'base64');

// The transaction inside the PSBT above, without its signatures.
const TX_HEX = PSBT_BYTES.subarray(8, 8 + PSBT_BYTES[7]).toString('hex');

const psbtFrames = (maxFragmentLength: number): string[] => {
    const encoder: UREncoder = new CryptoPSBT(PSBT_BYTES).toUREncoder(
        maxFragmentLength
    );
    const frames: string[] = [];
    for (let i = 0; i < encoder.fragmentsLength; i++) {
        frames.push(encoder.nextPart());
    }
    return frames;
};

const mount = async () => {
    const navigation = { goBack: jest.fn(), navigate: jest.fn() };
    await render(<HandleAnythingQRScanner navigation={navigation as any} />);
    return navigation;
};

const camera = () =>
    screen.container.queryAll((n) => n.type === 'QRCodeScanner')[0];

// Hands `data` to the camera's scan callback, as QRCodeScanner does.
const scan = async (data: string) =>
    act(async () => camera().props.handleQRScanned(data));

beforeEach(() => {
    jest.clearAllMocks();
    mockHandleAnything.mockResolvedValue(['Route', { from: 'scan' }]);
    jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('HandleAnythingQRScanner BC-UR', () => {
    it('turns a crypto-account UR into the fingerprint, zpub and address type', async () => {
        const navigation = await mount();
        await scan(CRYPTO_ACCOUNT_UR);

        expect(mockHandleAnything).toHaveBeenCalledTimes(1);
        expect(JSON.parse(mockHandleAnything.mock.calls[0][0])).toEqual({
            MasterFingerprint: '73C5DA0A',
            ExtPubKey: ZPUB,
            AddressType: walletrpc.AddressType.WITNESS_PUBKEY_HASH
        });
        expect(navigation.navigate).toHaveBeenCalledWith('Route', {
            from: 'scan'
        });
    });

    it('decodes the multi-account crypto-account test vector', async () => {
        await mount();
        await scan(SPEC_ACCOUNT_FRAMES[0]);
        expect(mockHandleAnything).not.toHaveBeenCalled();
        await scan(SPEC_ACCOUNT_FRAMES[1]);

        expect(mockHandleAnything).toHaveBeenCalledTimes(1);
        expect(
            JSON.parse(mockHandleAnything.mock.calls[0][0]).MasterFingerprint
        ).toBe('37B5EED4');
    });

    it('turns a single-part crypto-psbt UR into base64', async () => {
        const frames = psbtFrames(10000);
        expect(frames).toHaveLength(1);
        const [frame] = frames;

        const navigation = await mount();
        await scan(frame);

        expect(navigation.navigate).toHaveBeenCalledWith('PSBT', {
            psbt: PSBT_BASE64
        });
        expect(mockHandleAnything).not.toHaveBeenCalled();
    });

    it('collects an animated crypto-psbt UR before handling it', async () => {
        const frames = psbtFrames(120);
        expect(frames.length).toBeGreaterThan(2);

        const navigation = await mount();
        await scan(frames[0]);

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(camera().props.mode).toBe('BC-UR');
        expect(camera().props.parts).toBe(1);
        expect(camera().props.totalParts).toBe(frames.length);

        // A repeated frame is ignored.
        await scan(frames[0]);
        expect(camera().props.parts).toBe(1);

        for (const frame of frames.slice(1)) await scan(frame);

        expect(navigation.navigate).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith('PSBT', {
            psbt: PSBT_BASE64
        });
    });

    // ZEUS shows a transaction as a `bytes` UR
    it('opens a transaction from a bytes UR', async () => {
        const ur = UR.fromBuffer(Buffer.from(TX_HEX, 'hex'));

        const navigation = await mount();
        await scan(new UREncoder(ur, 10000).nextPart());

        expect(navigation.navigate).toHaveBeenCalledWith('TxHex', {
            txHex: TX_HEX
        });
    });

    it('turns a bytes UR into its UTF-8 text', async () => {
        await mount();
        await scan(BYTES_UR);

        expect(mockHandleAnything).toHaveBeenCalledWith('hello from a UR');
    });

    it('shows an error for a crypto-psbt UR without a PSBT', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const ur = new CryptoPSBT(Buffer.from([1, 2, 3])).toUR();

        const navigation = await mount();
        await scan(new UREncoder(ur, 10000).nextPart());

        expect(alert).toHaveBeenCalledWith(
            'general.error',
            'utils.handleAnything.notValid',
            expect.any(Array),
            { cancelable: false }
        );
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('drops a malformed UR and accepts the next scan', async () => {
        const navigation = await mount();
        await scan(MALFORMED_ACCOUNT_UR);

        expect(mockHandleAnything).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(camera().props.parts).toBe(0);

        await scan(BYTES_UR);
        expect(mockHandleAnything).toHaveBeenCalledWith('hello from a UR');
    });
});

describe('HandleAnythingQRScanner BBQr', () => {
    const scanBBQr = async (raw: Uint8Array, fileType: FileType) => {
        // small QR codes, so that the data needs several frames
        const { parts } = splitQRs(raw, fileType, { maxVersion: 6 });
        for (const part of parts) await scan(part);
        return parts;
    };

    it('collects the frames of a PSBT and opens it', async () => {
        const navigation = await mount();
        const parts = await scanBBQr(PSBT_BYTES, 'P');

        expect(parts.length).toBeGreaterThan(2);
        expect(navigation.navigate).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith('PSBT', {
            psbt: PSBT_BASE64
        });
    });

    it('opens a transaction', async () => {
        const navigation = await mount();
        await scanBBQr(Buffer.from(TX_HEX, 'hex'), 'T');

        expect(navigation.navigate).toHaveBeenCalledWith('TxHex', {
            txHex: TX_HEX
        });
    });

    it.each<[string, FileType, string]>([
        ['JSON', 'J', '{"MasterFingerprint":"73C5DA0A","Label":"Кошелёк"}'],
        ['text', 'U', 'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMw']
    ])('passes on %s as it is', async (_, fileType, text) => {
        const navigation = await mount();
        await scanBBQr(Buffer.from(text, 'utf-8'), fileType);

        expect(mockHandleAnything).toHaveBeenCalledWith(text);
        expect(navigation.navigate).toHaveBeenCalledWith('Route', {
            from: 'scan'
        });
    });

    it('shows an error for a file it cannot open', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const navigation = await mount();
        await scanBBQr(Uint8Array.of(1, 2, 3), 'B');

        expect(alert).toHaveBeenCalledWith(
            'general.error',
            'utils.handleAnything.notValid',
            expect.any(Array),
            { cancelable: false }
        );
        expect(mockHandleAnything).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });
});

describe('HandleAnythingQRScanner when handleAnything fails', () => {
    it('shows the error and closes the scanner', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        mockHandleAnything.mockRejectedValue('boom');
        const navigation = await mount();

        await scan('q5891 not a token');

        expect(mockHandleAnything).toHaveBeenCalledWith('q5891 not a token');
        expect(alert).toHaveBeenCalledWith(
            'general.error',
            'boom',
            expect.any(Array),
            { cancelable: false }
        );
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });
});
