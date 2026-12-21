import BaseModel from './BaseModel';

export default class NetworkInfo extends BaseModel {
    declare graph_diameter: number;
    declare avg_out_degree: number;
    declare max_out_degree: number;
    declare num_nodes: number;
    declare num_channels: number;
    declare total_network_capacity: string;
    declare avg_channel_size: number;
    declare min_channel_size: string;
    declare max_channel_size: string;
    declare median_channel_size_sat: string;
    declare num_zombie_chans: string;
}
