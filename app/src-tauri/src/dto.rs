use serde::{Deserialize, Serialize};

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConnectionRequest {
    pub host: String,
    pub key_path: Option<String>,
    pub server_type: Option<String>,
    pub user: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerActionRequest {
    pub server_type: Option<String>,
    pub host: String,
    pub user: String,
    pub key_path: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub namespace: String,
    pub battlegroup_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTunnelStartRequest {
    pub tunnel_id: String,
    pub server_kind: String,
    pub service: String,
    pub host: String,
    pub user: String,
    pub key_path: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub namespace: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTunnelStopRequest {
    pub tunnel_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTunnelStartRequest {
    pub tunnel_id: String,
    pub server_kind: String,
    pub host: String,
    pub user: String,
    pub key_path: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub protocol: String,
    pub remote_port: u16,
    pub local_port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTunnelStatus {
    pub tunnel_id: String,
    pub service: String,
    pub local_port: u16,
    pub remote_port: u16,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBattlegroupStatus {
    pub stop: bool,
    pub phase: String,
    #[serde(default)]
    pub database_phase: String,
    /// Wrapper's `Gateway` column. Kept under the old name for UI compatibility.
    pub server_group_phase: String,
    pub director_phase: String,
    #[serde(default)]
    pub uptime: String,
    #[serde(default)]
    pub server_stats: Vec<RemoteBattlegroupServerStat>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBattlegroupServerStat {
    pub map: String,
    pub raw_map: String,
    pub sietch: String,
    pub partition_index: Option<u64>,
    pub dimension: Option<i64>,
    pub phase: String,
    pub ready: String,
    pub players: String,
    pub age: String,
    pub game_phase: String,
    pub runtime_ready: String,
    pub simulation_fps: Option<f64>,
    pub battlegroup_leader: Option<bool>,
    pub restarts: Option<u64>,
    pub server_name: String,
    pub game_port: Option<u64>,
    pub igw_port: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerStatus {
    pub battlegroup: RemoteBattlegroupStatus,
    pub package: RemoteServerPackageStatus,
    pub collected_at: String,
    pub host_metrics: Option<RemoteHostMetrics>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostMetrics {
    pub kernel: Option<String>,
    pub memory_available_bytes: Option<u64>,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub swap_total_bytes: u64,
    pub cpu_usage_percent: Option<f64>,
    pub load_average_one: Option<f64>,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
    pub uptime_seconds: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerPackageStatus {
    pub installed_build_id: Option<String>,
    pub battlegroup_version: Option<String>,
    pub live_battlegroup_version: Option<String>,
    pub operator_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerComponent {
    pub name: String,
    pub log_key: String,
    pub category: String,
    pub component_kind: String,
    pub state: String,
    pub tone: String,
    pub summary: String,
    pub details: Vec<String>,
    pub ready_pods: Option<u64>,
    pub total_pods: Option<u64>,
    pub restart_count: u64,
    pub cpu_millicores: Option<f64>,
    pub memory_bytes: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteComponentLogRequest {
    pub server_type: Option<String>,
    pub host: String,
    pub user: String,
    pub key_path: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub namespace: String,
    pub component: String,
    pub tail: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteComponentLogResult {
    pub component: String,
    pub output: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteComponentRestartRequest {
    pub server_type: Option<String>,
    pub host: String,
    pub user: String,
    pub key_path: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub namespace: String,
    pub component: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteComponentRestartResult {
    pub component: String,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerRecord {
    #[serde(rename = "type")]
    pub server_type: String,
    pub id: String,
    pub name: String,
    pub host: String,
    pub user: String,
    pub key_path: String,
    pub port: u16,
    pub namespace: String,
    pub battlegroup_name: String,
    pub world_unique_name: String,
    pub phase: String,
}
