jest.mock('./LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));
jest.mock('./BackendUtils', () => ({
    __esModule: true,
    default: { supportsMessageSigning: jest.fn(() => true) }
}));
jest.mock('react-native-notifications', () => ({
    Notifications: { postLocalNotification: jest.fn() }
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {}, implementation: 'lnd' },
    fiatStore: {},
    unitsStore: { units: 'sats' },
    notesStore: {}
}));

import NostrConnectUtils from './NostrConnectUtils';
import * as Form from './NWCConnectionFormUtils';
import { BudgetRenewalType, PermissionType } from '../models/NWCConnection';

const RELAYS = ['wss://relay.one', 'wss://relay.two'];
const DAY = 24 * 60 * 60 * 1000;
const context = (overrides: Partial<Form.FormContext> = {}) => ({
    defaultRelays: RELAYS,
    maxBudgetSats: 500_000,
    ...overrides
});
const named = (overrides: Partial<Form.NWCConnectionForm> = {}) => ({
    ...Form.createDefaultForm(RELAYS),
    name: 'App',
    ...overrides
});
const readOnly = () =>
    Form.selectPermissionType(named(), PermissionType.ReadOnly);

describe('NWCConnectionFormUtils', () => {
    describe('steps', () => {
        it('has a budget step only for a connection that can pay', () => {
            expect(Form.getSteps(named())).toEqual([
                'connection',
                'budget',
                'review'
            ]);
            expect(Form.getSteps(readOnly())).toEqual(['connection', 'review']);
            expect(
                Form.getSteps(
                    Form.selectPermissionType(
                        named(),
                        PermissionType.InvoiceOnly
                    )
                )
            ).toEqual(['connection', 'review']);
        });
    });

    describe('connection step', () => {
        it('needs a name and at least one permission', () => {
            expect(
                Form.getConnectionError(named({ name: '  ' }), context())
            ).toBe(
                'stores.NostrWalletConnectStore.error.connectionNameRequired'
            );
            // Custom with every box unticked
            let none = Form.selectPermissionType(
                named(),
                PermissionType.Custom
            );
            none.permissions.forEach((permission) => {
                none = Form.togglePermission(none, permission);
            });
            expect(none.permissions).toEqual([]);
            expect(none.permissionType).toBeNull();
            expect(Form.getConnectionError(none, context())).toBe(
                'views.Settings.NostrWalletConnect.validation.permissionsRequired'
            );
            expect(Form.getConnectionError(named(), context())).toBeUndefined();
        });

        it('requires wss:// for a new custom relay', () => {
            const custom = (url: string) =>
                named({ relay: Form.CUSTOM_RELAY, customRelayUrl: url });
            expect(
                Form.getConnectionError(
                    custom('wss://relay.example.com'),
                    context()
                )
            ).toBeUndefined();
            expect(
                Form.getConnectionError(
                    custom('ws://relay.example.com'),
                    context()
                )
            ).toBe('views.Settings.NostrWalletConnect.validation.invalidRelay');
            expect(
                Form.getConnectionError(custom(''), context())
            ).toBeDefined();
        });

        it('keeps an existing ws:// relay valid when editing', () => {
            const form = named({
                relay: Form.CUSTOM_RELAY,
                customRelayUrl: 'ws://relay.example.com'
            });
            const editing = context({
                originalRelayUrl: 'ws://relay.example.com'
            });
            expect(Form.getConnectionError(form, editing)).toBeUndefined();
            expect(
                Form.getConnectionError(
                    { ...form, customRelayUrl: 'ws://other.example.com' },
                    editing
                )
            ).toBeDefined();
        });
    });

    describe('access level', () => {
        it('turns the selected level off when it is picked again', () => {
            const off = Form.selectPermissionType(
                Form.togglePermission(named(), 'sign_message'),
                PermissionType.FullAccess
            );
            expect(off.permissionType).toBeNull();
            // Sign Message is kept, but is not enough on its own
            expect(off.permissions).toEqual(['sign_message']);
            expect(Form.getConnectionError(off, context())).toBe(
                'views.Settings.NostrWalletConnect.validation.permissionsRequired'
            );
        });

        it('starts Custom from the permissions selected so far', () => {
            const custom = Form.selectPermissionType(
                readOnly(),
                PermissionType.Custom
            );
            expect(custom.permissionType).toBe(PermissionType.Custom);
            expect(custom.permissions).toEqual(readOnly().permissions);
        });

        it('follows a preset the single permissions match', () => {
            const custom = Form.togglePermission(readOnly(), 'make_invoice');
            expect(custom.permissionType).toBe(PermissionType.Custom);
            expect(
                Form.togglePermission(custom, 'make_invoice').permissionType
            ).toBe(PermissionType.ReadOnly);
        });

        it('keeps a preset when Sign Message is added', () => {
            const form = Form.togglePermission(readOnly(), 'sign_message');
            expect(form.permissionType).toBe(PermissionType.ReadOnly);
            expect(form.permissions).toContain('sign_message');
        });
    });

    describe('budget', () => {
        it('clears the budget when paying is removed', () => {
            const paying = Form.setBudget(named(), 50_000);
            expect(
                Form.selectPermissionType(paying, PermissionType.ReadOnly)
                    .budgetSats
            ).toBe(0);
            expect(
                Form.togglePermission(paying, 'pay_invoice').budgetSats
            ).toBe(0);
            // a change that keeps paying keeps the budget
            expect(
                Form.togglePermission(paying, 'get_balance').budgetSats
            ).toBe(50_000);
        });

        it('rounds fractional sats down', () => {
            expect(Form.toBudgetSats('1234.9')).toBe(1234);
            expect(Form.toBudgetSats(0.4)).toBe(0);
            expect(Form.toBudgetSats('')).toBe(0);
            expect(Form.toBudgetSats('abc')).toBe(0);
            expect(Form.toBudgetSats(-5)).toBe(0);
        });

        it('blocks a budget of 0 and one above MAX_BUDGET', () => {
            expect(Form.getBudgetError(named(), context())).toBe(
                'views.Settings.NostrWalletConnect.validation.budgetRequired'
            );
            expect(
                Form.getBudgetError(
                    Form.setBudget(named(), Form.MAX_BUDGET + 1),
                    context()
                )
            ).toBe(
                'views.Settings.NostrWalletConnect.validation.budgetAboveLimit'
            );
            expect(
                Form.getBudgetError(
                    Form.setBudget(named(), Form.MAX_BUDGET),
                    context()
                )
            ).toBeUndefined();
            expect(
                Form.getBudgetError(Form.setBudget(named(), 10_000), context())
            ).toBeUndefined();
            expect(Form.getBudgetError(readOnly(), context())).toBeUndefined();
        });

        it('keeps a saved budget the balance has since dropped below', () => {
            const form = Form.setBudget(named(), 600_000);
            expect(
                Form.getBudgetError(
                    form,
                    context({ originalBudgetSats: 600_000 })
                )
            ).toBeUndefined();
        });

        it('allows lowering a saved budget, blocks one above MAX_BUDGET', () => {
            const ctx = context({ originalBudgetSats: 1_000_000 });
            expect(
                Form.getBudgetError(Form.setBudget(named(), 800_000), ctx)
            ).toBeUndefined();
            expect(
                Form.getBudgetError(
                    Form.setBudget(named(), Form.MAX_BUDGET + 1),
                    ctx
                )
            ).toBe(
                'views.Settings.NostrWalletConnect.validation.budgetAboveLimit'
            );
        });

        it('keeps paying with no budget only for a connection saved that way', () => {
            const unlimited = named();
            expect(Form.hasNoBudget(unlimited)).toBe(true);
            expect(Form.hasNoBudget(readOnly())).toBe(false);
            expect(
                Form.getBudgetError(
                    unlimited,
                    context({ originalHasNoBudget: true })
                )
            ).toBeUndefined();
            expect(Form.getBudgetError(unlimited, context())).toBe(
                'views.Settings.NostrWalletConnect.validation.budgetRequired'
            );
        });
    });

    describe('expiry', () => {
        it('defaults to 1 week', () => {
            const form = Form.createDefaultForm(RELAYS);
            expect(Form.getExpiryPreset(form)).toBe('week');
            expect(form.expiresAt!.getTime()).toBeGreaterThan(
                Date.now() + 7 * DAY - 60_000
            );
        });

        it('checks the custom expiry range', () => {
            const custom = Form.selectExpiryPreset(
                named(),
                Form.CUSTOM_EXPIRY_PRESET
            );
            expect(Form.getExpiryError(custom)).toBe(
                'cashu.invalidDurationNumber'
            );
            expect(
                Form.getExpiryError(
                    Form.setCustomExpiry(custom, { value: '3' })
                )
            ).toBeUndefined();
            expect(
                Form.getExpiryError(
                    Form.setCustomExpiry(custom, { value: '1000' })
                )
            ).toBe('cashu.durationTooLong');
            expect(
                Form.setCustomExpiry(custom, { value: '1a2' }).customExpiryValue
            ).toBe(12);
        });
    });

    describe('editing', () => {
        const connection = (overrides: Record<string, any> = {}): any => ({
            id: 'id',
            name: 'Test',
            relayUrl: 'wss://relay.one',
            permissions: NostrConnectUtils.getReadOnlyPermissions(),
            createdAt: new Date(),
            expiresAt: undefined,
            budgetRenewal: 'never',
            ...overrides
        });

        it('loads a connection with no changes', () => {
            const form = Form.formFromConnection(connection(), RELAYS);
            expect(form.permissionType).toBe(PermissionType.ReadOnly);
            expect(Form.getExpiryPreset(form)).toBe('never');
            expect(Form.hasChanges(form, form)).toBe(false);
            expect(Form.hasChanges({ ...form, name: 'Renamed' }, form)).toBe(
                true
            );
        });

        it('loads a relay that is not a default as Custom', () => {
            const form = Form.formFromConnection(
                connection({ relayUrl: 'ws://relay.example.com' }),
                RELAYS
            );
            expect(form.relay).toBe(Form.CUSTOM_RELAY);
            expect(Form.getRelayUrl(form)).toBe('ws://relay.example.com');
        });

        // #5933: an expiry changed on a later day matches no preset, and
        // opened as Custom with an empty value that could not be saved
        it('keeps an expiry that matches no preset, and saves a rename', () => {
            const now = Date.now();
            const expiresAt = new Date(now + 7 * DAY);
            const original = Form.formFromConnection(
                connection({ createdAt: new Date(now - 30 * DAY), expiresAt }),
                RELAYS
            );
            expect(original.expiryPresetIndex).toBe(Form.NO_EXPIRY_PRESET);
            expect(Form.getFormError(original, context())).toBeUndefined();

            const params = Form.buildConnectionParams(
                { ...original, name: 'Renamed' },
                { isEdit: true }
            );
            expect(params.name).toBe('Renamed');
            expect(params.expiresAt).toEqual(expiresAt);
            expect(params.customExpiryValue).toBeUndefined();
            expect(params).not.toHaveProperty('expiryPreset');
        });

        it('saves added payment permissions with their budget in one update', () => {
            const original = Form.formFromConnection(connection(), RELAYS);
            const form = Form.setBudget(
                Form.selectPermissionType(original, PermissionType.FullAccess),
                21_000
            );
            const params = Form.buildConnectionParams(form, { isEdit: true });
            expect(params.permissions).toContain('pay_invoice');
            expect(params.maxAmountSats).toBe(21_000);
            expect(params).not.toHaveProperty('budgetAmount');
        });

        it('clears the stored budget when paying is removed', () => {
            const original = Form.formFromConnection(
                connection({
                    permissions: NostrConnectUtils.getFullAccessPermissions(),
                    maxAmountSats: 5000
                }),
                RELAYS
            );
            const form = Form.togglePermission(original, 'pay_invoice');
            const params = Form.buildConnectionParams(form, { isEdit: true });
            expect(params.maxAmountSats).toBeUndefined();
            expect(Form.hasChanges(form, original)).toBe(true);
        });
    });

    describe('creating', () => {
        it('saves the budget as budgetAmount, with the picked expiry', () => {
            const form = Form.selectExpiryPreset(
                {
                    ...Form.setBudget(named(), 10_000),
                    budgetRenewal: BudgetRenewalType.Monthly
                },
                1
            );
            const params = Form.buildConnectionParams(form, {
                isEdit: false
            });
            expect(params).toMatchObject({
                name: 'App',
                relayUrl: RELAYS[0],
                budgetAmount: 10_000,
                budgetRenewal: 'monthly',
                expiryPreset: 'month'
            });
            expect(params).not.toHaveProperty('maxAmountSats');
        });

        it('counts the expiry from when it is created, not opened', () => {
            jest.useFakeTimers();
            try {
                jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
                const form = named();
                jest.setSystemTime(new Date('2026-01-02T00:00:00Z'));
                const params = Form.buildConnectionParams(form, {
                    isEdit: false
                });
                expect(params.expiresAt.getTime()).toBe(
                    new Date('2026-01-09T00:00:00Z').getTime()
                );
                // an edit keeps the date in the form
                expect(
                    Form.buildConnectionParams(form, { isEdit: true }).expiresAt
                ).toBe(form.expiresAt);
            } finally {
                jest.useRealTimers();
            }
        });

        it('saves no budget for a connection that cannot pay', () => {
            const params = Form.buildConnectionParams(readOnly(), {
                isEdit: false
            });
            expect(params).not.toHaveProperty('budgetAmount');
        });
    });
});

describe('isWithinBudgetLimit', () => {
    it('allows up to MAX_BUDGET, or up to the saved budget', () => {
        const context = { originalBudgetSats: 5_000 };
        expect(Form.isWithinBudgetLimit(1_000, context)).toBe(true);
        expect(Form.isWithinBudgetLimit(5_000, context)).toBe(true);
        expect(Form.isWithinBudgetLimit(5_001, context)).toBe(true);
        expect(Form.isWithinBudgetLimit(Form.MAX_BUDGET, context)).toBe(true);
        expect(Form.isWithinBudgetLimit(Form.MAX_BUDGET + 1, context)).toBe(
            false
        );
        expect(Form.isWithinBudgetLimit(1_001, {})).toBe(true);
        expect(Form.isWithinBudgetLimit(Form.MAX_BUDGET + 1, {})).toBe(false);
    });
});

describe('nextBudgetRenewal', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.UTC(2026, 11, 14);

    it('has none for a budget that never renews', () => {
        expect(
            Form.nextBudgetRenewal(BudgetRenewalType.Never, undefined, now)
        ).toBeUndefined();
    });

    it('counts a new period from now', () => {
        expect(
            Form.nextBudgetRenewal(BudgetRenewalType.Weekly, undefined, now)
        ).toEqual(new Date(now + 7 * DAY));
    });

    it('ends the running period one period after it began', () => {
        const start = new Date(now - 10 * DAY);
        expect(
            Form.nextBudgetRenewal(BudgetRenewalType.Monthly, start, now)
        ).toEqual(new Date(now + 20 * DAY));
    });

    it('has none for a connection saved without a renewal', () => {
        expect(
            Form.nextBudgetRenewal(
                undefined as unknown as BudgetRenewalType,
                undefined,
                now
            )
        ).toBeUndefined();
    });

    it('counts from now when the period start cannot be read', () => {
        expect(
            Form.nextBudgetRenewal(
                BudgetRenewalType.Weekly,
                new Date('not a date'),
                now
            )
        ).toEqual(new Date(now + 7 * DAY));
    });

    it('counts from now when the period is already over', () => {
        const start = new Date(now - 2 * DAY);
        expect(
            Form.nextBudgetRenewal(BudgetRenewalType.Daily, start, now)
        ).toEqual(new Date(now + DAY));
    });
});
