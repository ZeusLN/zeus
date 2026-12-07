import ChannelPicker from './HopPicker';
import Channel from '../models/Channel';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../stores/ChannelsStore', () => ({
    ChannelsType: { Open: 0 }
}));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '' }));
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/Modal', () => 'Modal');
jest.mock('./Channels/ChannelItem', () => ({ ChannelItem: 'ChannelItem' }));
jest.mock('./Channels/ChannelsFilter', () => 'ChannelsFilter');
jest.mock('./LoadingIndicator', () => 'LoadingIndicator');

describe('HopPicker refresh', () => {
    it('keeps a 0-conf channel selected once it gets a short channel id', async () => {
        const before = new Channel({
            user_channel_id: 'user-1',
            chan_id: '',
            channel_id: 'abc'
        });
        const after = new Channel({
            user_channel_id: 'user-1',
            chan_id: '123x1x0',
            channel_id: 'abc'
        });
        const picker = new ChannelPicker({
            ChannelsStore: {
                channels: [after],
                getChannels: () => Promise.resolve()
            }
        } as any);
        picker.state = { ...picker.state, selectedChannels: [before] };
        picker.setState = jest.fn();

        picker.refreshChannels();
        await Promise.resolve();

        expect(picker.setState).toHaveBeenCalledWith({
            selectedChannels: [after]
        });
    });
});
