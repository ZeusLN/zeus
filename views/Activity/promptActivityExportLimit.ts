import { Alert } from 'react-native';

import { localeString } from '../../utils/LocaleUtils';
import { ActivityExportLimitAction } from '../../utils/ActivityPagingUtils';

export const promptActivityExportLimit = (
    fetchedCount: number
): Promise<ActivityExportLimitAction> =>
    new Promise((resolve) => {
        Alert.alert(
            localeString('views.ActivityExport.limitReachedTitle'),
            localeString('views.ActivityExport.limitReachedMessage', {
                count: fetchedCount.toLocaleString()
            }),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel',
                    onPress: () => resolve('cancel')
                },
                {
                    text: localeString('views.ActivityExport.savePartial'),
                    onPress: () => resolve('partial')
                },
                {
                    text: localeString('views.ActivityExport.continue'),
                    onPress: () => resolve('continue')
                }
            ],
            {
                cancelable: true,
                onDismiss: () => resolve('cancel')
            }
        );
    });
