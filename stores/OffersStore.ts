import { action, observable, runInAction } from 'mobx';

import BackendUtils from '../utils/BackendUtils';
import { listAllOffers } from '../utils/Bolt12OfferUtils';
import { errorToUserFriendly } from '../utils/ErrorUtils';

export default class OffersStore {
    @observable public offers: Array<any> = [];
    @observable public loading: boolean = false;
    @observable public error: boolean = false;
    @observable public error_msg: string;

    @action
    public listOffers = async () => {
        this.loading = true;
        this.error = false;
        this.error_msg = '';

        await listAllOffers((params) => BackendUtils.listOffers(params))
            .then((offers) => {
                runInAction(() => {
                    this.offers = offers;
                    this.loading = false;
                });
            })
            .catch((e: any) => {
                const errorMsg = errorToUserFriendly(e);
                runInAction(() => {
                    this.offers = [];
                    this.error = true;
                    this.error_msg = errorMsg;
                    this.loading = false;
                });
            });
    };

    @action
    public disableOffer = async (offer_id: string) => {
        this.loading = true;
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.disableOffer({ offer_id })
            .then((data: any) => {
                this.loading = false;
                return data;
            })
            .catch((e: any) => {
                const errorMsg = errorToUserFriendly(e);
                runInAction(() => {
                    this.error = true;
                    this.error_msg = errorMsg;
                    this.loading = false;
                });
            });
    };

    @action
    public enableOffer = async (offer_id: string) => {
        this.loading = true;
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.enableOffer({ offer_id })
            .then((data: any) => {
                this.loading = false;
                return data;
            })
            .catch((e: any) => {
                const errorMsg = errorToUserFriendly(e);
                runInAction(() => {
                    this.error = true;
                    this.error_msg = errorMsg;
                    this.loading = false;
                });
            });
    };

    @action
    public createOffer = async (data: any) => {
        this.loading = true;
        this.error = false;
        this.error_msg = '';

        return await BackendUtils.createOffer(data)
            .then((data: any) => {
                this.loading = false;
                return data;
            })
            .catch((e: any) => {
                console.error('OffersStore.createOffer error:', e);
                const errorMsg = errorToUserFriendly(e);
                runInAction(() => {
                    this.error = true;
                    this.error_msg = errorMsg;
                    this.loading = false;
                });
            });
    };
}
