jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../../stores/LightningAddressStore', () => ({}));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../components/TextInput', () => 'TextInput');
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../../assets/images/SVG/Add.svg', () => 'Svg');

// Records whether the picker ran inside duringSystemDialog
let mockInsideDialog = false;
const mockPickerCalls: boolean[] = [];
let mockPickerResponse: any;
let mockPickerImpl: (() => Promise<any>) | undefined;
jest.mock('react-native-image-picker', () => ({
    launchImageLibrary: jest.fn(async () => {
        mockPickerCalls.push(mockInsideDialog);
        if (mockPickerImpl) return mockPickerImpl();
        return mockPickerResponse;
    })
}));
jest.mock('../../utils/BackgroundLockUtils', () => ({
    duringSystemDialog: async (task: () => Promise<any>) => {
        mockInsideDialog = true;
        try {
            return await task();
        } finally {
            mockInsideDialog = false;
        }
    }
}));

import EditProfile from './EditProfile';

const createView = () => {
    const view = new EditProfile({
        navigation: {},
        LightningAddressStore: { image: null, bio: '' }
    } as any);
    view.setState = jest.fn() as any;
    return view;
};

describe('EditProfile selectPhoto', () => {
    beforeEach(() => {
        mockPickerCalls.length = 0;
        mockPickerImpl = undefined;
    });

    it('opens the photo picker with the background lock suppressed and keeps the photo', async () => {
        mockPickerResponse = { assets: [{ base64: 'aGVsbG8=' }] };
        const view = createView();

        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);
        expect(view.setState).toHaveBeenCalledWith({
            imageBase64: 'aGVsbG8='
        });
    });

    it('changes nothing when the picker is canceled', async () => {
        mockPickerResponse = { didCancel: true };
        const view = createView();

        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);
        expect(view.setState).not.toHaveBeenCalled();
    });

    it('ignores repeated launches while a photo selection is in progress and allows another afterward', async () => {
        let resolveFirst!: (value: any) => void;
        mockPickerImpl = () =>
            new Promise((resolve) => {
                resolveFirst = resolve;
            });
        const view = createView();

        const first = view.selectPhoto();
        const second = view.selectPhoto();

        expect(mockPickerCalls).toEqual([true]);

        resolveFirst({ didCancel: true });
        await Promise.all([first, second]);

        mockPickerImpl = undefined;
        mockPickerResponse = { didCancel: true };
        await view.selectPhoto();

        expect(mockPickerCalls).toEqual([true, true]);
    });
});
