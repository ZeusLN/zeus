import BackendUtils from './BackendUtils';
import type Channel from '../models/Channel';

export const MAX_ROUTE_HINTS_LND = 20;
export const MAX_ROUTE_HINTS_LDK = 3;

// LDK Node (user channel id based hints) caps hints lower than LND
export const maxRouteHints = (): number =>
    BackendUtils.supportsRouteHintUserChannelIds()
        ? MAX_ROUTE_HINTS_LDK
        : MAX_ROUTE_HINTS_LND;

// On user channel id backends (LDK Node) only channels that are ready and
// have the counterparty's forwarding info can be used as route hints
export const routeHintChannels = (channels: Channel[]): Channel[] =>
    BackendUtils.supportsRouteHintUserChannelIds()
        ? channels.filter((channel) => channel.canBeRouteHint)
        : channels;
