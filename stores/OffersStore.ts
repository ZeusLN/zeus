import { action, observable, runInAction } from 'mobx';

import SettingsStore from './SettingsStore';
import BackendUtils from '../utils/BackendUtils';
import { listAllOffers } from '../utils/Bolt12OfferUtils';
import { errorToUserFriendly } from '../utils/ErrorUtils';

export default class OffersStore {
    @observable public offers: Array<any> = [];
    @observable public loading: boolean = false;
    @observable public error: boolean = false;
    @observable public error_msg: string;
    private settingsStore: SettingsStore;
    private listRequestSeq: number = 0;
    private loadingSeq: number = 0;

    constructor(settingsStore: SettingsStore) {
        this.settingsStore = settingsStore;
    }

    private beginLoading = () => {
        const loadingSeq = ++this.loadingSeq;
        this.loading = true;
        return loadingSeq;
    };

    private finishLoading = (loadingSeq: number) => {
        if (loadingSeq === this.loadingSeq) {
            runInAction(() => {
                this.loading = false;
            });
        }
    };

    private handleMutationError = (
        e: any,
        loadingSeq: number,
        isConnectionCurrent: () => boolean
    ) => {
        const ownsLoading = loadingSeq === this.loadingSeq;
        const shouldSetError = isConnectionCurrent() && ownsLoading;
        if (!shouldSetError && !ownsLoading) return;
        const errorMsg = shouldSetError ? errorToUserFriendly(e) : '';
        runInAction(() => {
            if (shouldSetError) {
                this.error = true;
                this.error_msg = errorMsg;
            }
            if (ownsLoading) {
                this.loading = false;
            }
        });
    };

    @action
    public listOffers = async () => {
        const seq = ++this.listRequestSeq;
        const loadingSeq = this.beginLoading();
        const isConnectionCurrent = this.settingsStore.getConnectionGuard();
        const isCurrent = () =>
            seq === this.listRequestSeq && isConnectionCurrent();

        this.error = false;
        this.error_msg = '';

        await listAllOffers((params) => BackendUtils.listOffers(params), {
            shouldContinue: isCurrent
        })
            .then((offers) => {
                const current = isCurrent();
                const ownsLoading = loadingSeq === this.loadingSeq;
                if (!current && !ownsLoading) return;
                runInAction(() => {
                    if (current) {
                        this.offers = offers;
                    }
                    if (ownsLoading) {
                        this.loading = false;
                    }
                });
            })
            .catch((e: any) => {
                const current = isCurrent();
                const ownsLoading = loadingSeq === this.loadingSeq;
                const shouldSetError = current && ownsLoading;
                if (!shouldSetError && !ownsLoading) return;
                const errorMsg = shouldSetError ? errorToUserFriendly(e) : '';
                runInAction(() => {
                    if (shouldSetError) {
                        this.offers = [];
                        this.error = true;
                        this.error_msg = errorMsg;
                    }
                    if (ownsLoading) {
                        this.loading = false;
                    }
                });
            });
    };

    @action
    public disableOffer = async (offer_id: string) => {
        const loadingSeq = this.beginLoading();
        const isConnectionCurrent = this.settingsStore.getConnectionGuard();
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.disableOffer({ offer_id })
            .then((data: any) => {
                this.finishLoading(loadingSeq);
                return data;
            })
            .catch((e: any) => {
                this.handleMutationError(e, loadingSeq, isConnectionCurrent);
            });
    };

    @action
    public enableOffer = async (offer_id: string) => {
        const loadingSeq = this.beginLoading();
        const isConnectionCurrent = this.settingsStore.getConnectionGuard();
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.enableOffer({ offer_id })
            .then((data: any) => {
                this.finishLoading(loadingSeq);
                return data;
            })
            .catch((e: any) => {
                this.handleMutationError(e, loadingSeq, isConnectionCurrent);
            });
    };

    @action
    public createOffer = async (data: any) => {
        const loadingSeq = this.beginLoading();
        const isConnectionCurrent = this.settingsStore.getConnectionGuard();
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.createOffer(data)
            .then((data: any) => {
                this.finishLoading(loadingSeq);
                return data;
            })
            .catch((e: any) => {
                console.error('OffersStore.createOffer error:', e);
                this.handleMutationError(e, loadingSeq, isConnectionCurrent);
            });
    };
}
