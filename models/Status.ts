import { localeString } from '../utils/LocaleUtils';

export enum Status {
    Online = localeString('general.online'),
    Active = localeString('general.active'),
    Stable = localeString('channel.status.stable'),
    Unstable = localeString('channel.status.unstable'),
    Error = localeString('general.error'),
    Offline = localeString('general.offline'),
    Opening = localeString('channel.status.opening'),
    Closing = localeString('channel.status.closing'),
    Splicing = localeString('channel.status.splicing'),
    ReadOnly = localeString('views.Settings.NostrWalletConnect.readOnly'),
    InvoiceOnly = localeString('views.Settings.NostrWalletConnect.invoiceOnly'),
    LimitExceed = localeString('general.limitexceed'),
    LowBudget = localeString('views.Settings.NostrWalletConnect.lowBudget'),
    Lightning = localeString('general.lightning'),
    Cashu = localeString('general.cashu')
}

export enum ExpirationStatus {
    Expiring = localeString('channel.expirationStatus.expiring'),
    Expired = localeString('channel.expirationStatus.expired'),
    LSPDiscretion = localeString('general.warning')
}
