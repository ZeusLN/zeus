jest.mock('../stores/Stores', () => ({}));

import CashuInvoice from './CashuInvoice';
import * as LocaleUtils from '../utils/LocaleUtils';

// decodes with timestamp 1700074718 and expiry 3600 (see Bolt11Utils.test.ts)
const paymentRequest =
    'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';

describe('CashuInvoice.determineFormattedOriginalTimeUntilExpiry', () => {
    it('humanizes the expiry of the mint quote invoice', () => {
        const invoice = new CashuInvoice({
            quote: 'quote-id',
            request: paymentRequest,
            mintUrl: 'https://mint.example.com'
        });
        invoice.determineFormattedOriginalTimeUntilExpiry('en');
        expect(invoice.formattedOriginalTimeUntilExpiry).toBe('1 hour');
    });

    it('formats "Never" when no expiry information is available', () => {
        const spy = jest
            .spyOn(LocaleUtils, 'localeString')
            .mockImplementation((key: string) => key);
        const invoice = new CashuInvoice({
            quote: 'quote-id',
            request: '',
            mintUrl: 'https://mint.example.com'
        });
        invoice.determineFormattedOriginalTimeUntilExpiry('en');
        expect(invoice.formattedOriginalTimeUntilExpiry).toBe(
            'models.Invoice.never'
        );
        spy.mockRestore();
    });
});

describe('CashuInvoice.isExpired with an undecodable request', () => {
    const quote = (expiry?: number) =>
        new CashuInvoice({
            quote: 'quote-id',
            request: 'not-a-bolt11-request',
            mintUrl: 'https://mint.example.com',
            expiry
        });
    const nowSeconds = () => Math.floor(Date.now() / 1000);

    it('falls back to the mint quote expiry once it has passed', () => {
        expect(quote(nowSeconds() - 60).isExpired).toBe(true);
    });

    it('is not expired while the mint quote expiry is in the future', () => {
        expect(quote(nowSeconds() + 3600).isExpired).toBe(false);
    });

    it('is not expired when the mint quote has no expiry', () => {
        expect(quote(0).isExpired).toBe(false);
        expect(quote(undefined).isExpired).toBe(false);
    });
});

describe('CashuInvoice expiry with a decodable request', () => {
    // paymentRequest: timestamp 1700074718, expiry 3600 => expires at 1700078318
    const decodable = (expiry?: number) =>
        new CashuInvoice({
            quote: 'quote-id',
            request: paymentRequest,
            mintUrl: 'https://mint.example.com',
            expiry
        });
    let nowSpy: jest.SpyInstance | undefined;

    afterEach(() => nowSpy?.mockRestore());

    it('is not expired when the mint expiry has passed but the invoice has not', () => {
        nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1700074838 * 1000);
        expect(decodable(1700074778).isExpired).toBe(false);
    });

    it('is expired when the invoice has expired but the mint expiry has not', () => {
        nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1700078319 * 1000);
        expect(decodable(1700081918).isExpired).toBe(true);
    });
});

describe('CashuInvoice expiry display with an undecodable request', () => {
    const now = 1700074718;
    const quote = (expiry?: number) =>
        new CashuInvoice({
            quote: 'quote-id',
            request: 'not-a-bolt11-request',
            mintUrl: 'https://mint.example.com',
            expiry
        });
    let nowSpy: jest.SpyInstance;
    let localeSpy: jest.SpyInstance;

    beforeEach(() => {
        nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now * 1000);
        localeSpy = jest
            .spyOn(LocaleUtils, 'localeString')
            .mockImplementation((key: string) => key);
    });
    afterEach(() => {
        nowSpy.mockRestore();
        localeSpy.mockRestore();
    });

    it('counts down to the mint expiry', () => {
        const invoice = quote(now + 3600);
        invoice.determineFormattedRemainingTimeUntilExpiry('en');
        expect(invoice.formattedTimeUntilExpiry).toBe('1\u00a0hour');
    });

    it('shows expired once the mint expiry has passed', () => {
        const invoice = quote(now - 60);
        invoice.determineFormattedRemainingTimeUntilExpiry('en');
        expect(invoice.formattedTimeUntilExpiry).toBe('views.Activity.expired');
    });

    it('shows never when the mint set no expiry', () => {
        const invoice = quote(0);
        invoice.determineFormattedRemainingTimeUntilExpiry('en');
        expect(invoice.formattedTimeUntilExpiry).toBe('models.Invoice.never');
    });

    it('hides the original expiration when only the mint expiry is known', () => {
        const invoice = quote(now + 3600);
        invoice.determineFormattedOriginalTimeUntilExpiry('en');
        expect(invoice.formattedOriginalTimeUntilExpiry).toBe('');
    });

    it('keeps "Never" as the original expiration when there is no expiry at all', () => {
        const invoice = quote(0);
        invoice.determineFormattedOriginalTimeUntilExpiry('en');
        expect(invoice.formattedOriginalTimeUntilExpiry).toBe(
            'models.Invoice.never'
        );
    });
});
