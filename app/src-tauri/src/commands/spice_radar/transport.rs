use std::{path::PathBuf, process::Stdio, time::Duration};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

use crate::dto::RemoteServerActionRequest;

pub(super) const CONTEXT_UNAVAILABLE: &str =
    "The battlegroup is not healthy or there is no single ready Deep Desert instance.";

pub(super) fn dns_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 253
        && s.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.as_bytes()[0].is_ascii_alphanumeric()
                && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn valid_request(r: &RemoteServerActionRequest) -> bool {
    (dns_name(&r.host) || r.host.parse::<std::net::IpAddr>().is_ok())
        && !r.user.is_empty()
        && r.user.len() <= 64
        && !r.user.starts_with('-')
        && r.user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        && r.port != 0
        && dns_name(&r.namespace)
        && dns_name(&r.battlegroup_name)
}

pub(super) async fn probe(
    r: &RemoteServerActionRequest,
    script: String,
) -> Result<String, &'static str> {
    // include_str! also includes Windows checkout line endings.
    let script = script.replace("\r\n", "\n");
    if !valid_request(r) {
        return Err("Invalid server profile; radar could not verify the target.");
    }
    let key = r
        .key_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .ok_or("Select an existing SSH key for this server.")?;
    #[cfg(windows)]
    let ssh =
        PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows OpenSSH is unavailable.")?)
            .join("System32")
            .join("OpenSSH")
            .join("ssh.exe");
    #[cfg(not(windows))]
    let ssh = PathBuf::from("/usr/bin/ssh");
    let mut cmd = Command::new(ssh);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
                                    // -F none ignores ProxyCommand/LocalCommand in per-user config. Do not
                                    // add, replace or learn VM keys; use the OS user's trusted known_hosts.
    cmd.args([
        "-F",
        "none",
        "-T",
        "-oBatchMode=yes",
        "-oStrictHostKeyChecking=yes",
        "-oUpdateHostKeys=no",
        "-oClearAllForwardings=yes",
        "-oForwardAgent=no",
        "-oIdentitiesOnly=yes",
        "-oConnectionAttempts=1",
        "-oConnectTimeout=4",
        "-oLogLevel=ERROR",
        "-p",
    ])
    .arg(r.port.to_string())
    .arg("-i")
    .arg(key)
    .arg("-l")
    .arg(&r.user)
    .arg("--")
    .arg(&r.host)
    .arg(format!(
        "timeout 14 sh -s -- {} {}",
        r.namespace, r.battlegroup_name
    ))
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|_| "Spice Radar needs the system OpenSSH client.")?;
    timeout(Duration::from_secs(18), async move {
        let mut stdin = child.stdin.take().ok_or("Could not open the radar connection.")?;
        stdin.write_all(script.as_bytes()).await.map_err(|_| "Could not send the radar read request.")?;
        drop(stdin);
        let mut result = Vec::new();
        child.stdout.take().ok_or("No radar response.")?.take(16385).read_to_end(&mut result)
            .await.map_err(|_| "Could not read the radar response.")?;
        if result.len() > 16384 {return Err("Unexpected radar response size.");}
        match child.wait().await.map_err(|_| "Radar connection failed.")?.code() {
            Some(0) => String::from_utf8(result).map_err(|_| "Unrecognized radar response."),
            Some(21) => Err(CONTEXT_UNAVAILABLE),
            Some(22) => Err("Current Deep Desert startup metadata is unavailable."),
            Some(255) => Err("SSH connection or host verification failed. Verify the VM's host key in your OpenSSH known_hosts."),
            _ => Err("The server could not provide a complete read-only radar snapshot."),
        }
    }).await.map_err(|_| "The radar read timed out.")?
}
