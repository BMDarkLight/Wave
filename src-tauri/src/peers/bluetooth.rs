// Wave
// Copyright (C) 2025 BMDarkLight
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

//! Bluetooth PAN carries the regular Wave protocol. Receiving arbitrary
//! Bluetooth audio is a separate OS service (A2DP sink).
use serde::Serialize;

#[derive(Serialize)]
pub struct Endpoint {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct BluetoothInfo {
    addresses: Vec<String>,
    receiver: Option<&'static str>,
    active: Option<String>,
    inputs: Vec<Endpoint>,
    outputs: Vec<Endpoint>,
    problem: Option<String>,
}

#[tauri::command]
pub async fn bluetooth_info() -> Result<BluetoothInfo, String> {
    crate::commands::blocking(|| {
        #[allow(unused_mut)]
        let mut info = BluetoothInfo {
            addresses: pan_addresses(),
            receiver: None,
            active: None,
            inputs: Vec::new(),
            outputs: Vec::new(),
            problem: None,
        };
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        if let Err(detail) = platform::inspect(&mut info) {
            info.problem = Some(detail);
        }
        Ok(info)
    })
    .await
}

/// Report addresses on the Bluetooth link even if it is point-to-point
/// and therefore omitted from the multicast discovery interface list.
fn pan_addresses() -> Vec<String> {
    let Some(port) = crate::share::port() else {
        return Vec::new();
    };
    let mut addresses: Vec<String> = Vec::new();
    #[cfg(all(unix, not(target_os = "ios")))]
    {
        #[cfg(target_os = "macos")]
        let mac_pan = std::process::Command::new("/usr/sbin/networksetup")
            .arg("-listallhardwareports")
            .output()
            .ok()
            .and_then(|output| {
                let listing = String::from_utf8_lossy(&output.stdout);
                listing
                    .split("\n\n")
                    .find(|section| section.contains("Bluetooth PAN"))?
                    .lines()
                    .find_map(|line| line.strip_prefix("Device: ").map(str::to_owned))
            });
        if let Ok(interfaces) = nix::ifaddrs::getifaddrs() {
            for interface in interfaces {
                let name = interface.interface_name.as_str();
                #[cfg(target_os = "macos")]
                let apple = mac_pan.as_deref() == Some(name);
                #[cfg(not(target_os = "macos"))]
                let apple = false;
                if !(apple
                    || name.starts_with("bnep")
                    || name.starts_with("bt-pan")
                    || name.starts_with("bt_tether"))
                {
                    continue;
                }
                if let Some(ip) = interface
                    .address
                    .as_ref()
                    .and_then(|a| a.as_sockaddr_in())
                    .map(|a| a.ip())
                {
                    if crate::share::http::is_local(ip.into()) && !ip.is_loopback() {
                        addresses.push(format!("{ip}:{port}"));
                    }
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    if let Ok(output) = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
          "Get-NetAdapter | Where-Object { $_.InterfaceDescription -like '*Bluetooth*' -and $_.Status -eq 'Up' } | Get-NetIPAddress -AddressFamily IPv4 | Select-Object -ExpandProperty IPAddress"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if let Ok(ip) = line.trim().parse::<std::net::Ipv4Addr>() {
                if crate::share::http::is_local(ip.into()) && !ip.is_loopback() {
                    addresses.push(format!("{ip}:{port}"));
                }
            }
        }
    }
    addresses.sort();
    addresses.dedup();
    addresses
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
static RECEIVER: parking_lot::Mutex<Option<platform::Receiver>> = parking_lot::Mutex::new(None);

pub fn stop() -> Result<(), String> {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let mut current = RECEIVER.lock();
        if let Some(receiver) = current.as_ref() {
            receiver.close()?;
            *current = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn bluetooth_receiver(
    input: Option<String>,
    output: Option<String>,
) -> Result<(), String> {
    crate::commands::blocking(move || {
        let Some(id) = input else { return stop() };
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        {
            let mut active = RECEIVER.lock();
            if active.is_some() {
                return Err("Disconnect the current receiver first".into());
            }
            *active = Some(platform::open(&id, output.as_deref())?);
            Ok(())
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        {
            let _ = (id, output);
            Err("Use Play there from a paired Wave over Bluetooth PAN on this system".into())
        }
    })
    .await
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use windows::Devices::Enumeration::DeviceInformation;
    use windows::Media::Audio::{AudioPlaybackConnection, AudioPlaybackConnectionOpenResultStatus};

    pub struct Receiver(String, AudioPlaybackConnection);
    impl Receiver {
        pub fn close(&self) -> Result<(), String> {
            self.1.Close().map_err(|e| e.to_string())
        }
    }

    fn devices() -> windows::core::Result<Vec<Endpoint>> {
        let selector = AudioPlaybackConnection::GetDeviceSelector()?;
        let devices = DeviceInformation::FindAllAsyncAqsFilter(&selector)?.get()?;
        (0..devices.Size()?)
            .map(|i| {
                let device = devices.GetAt(i)?;
                Ok(Endpoint {
                    id: device.Id()?.to_string(),
                    name: device.Name()?.to_string(),
                })
            })
            .collect()
    }

    pub fn inspect(info: &mut BluetoothInfo) -> Result<(), String> {
        info.receiver = Some("Windows Bluetooth audio");
        info.active = RECEIVER.lock().as_ref().map(|r| r.0.clone());
        info.inputs = devices().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn open(id: &str, _: Option<&str>) -> Result<Receiver, String> {
        let device = devices()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|d| d.id == id)
            .ok_or("Pair this device in Windows Bluetooth settings first")?;
        let connection = AudioPlaybackConnection::TryCreateFromId(&windows::core::HSTRING::from(
            device.id.as_str(),
        ))
        .map_err(|e| e.to_string())?;
        let start = || -> windows::core::Result<_> {
            connection.Start()?;
            connection.OpenAsync()?.get()?.Status()
        };
        match start() {
            Ok(AudioPlaybackConnectionOpenResultStatus::Success) => {
                Ok(Receiver(device.name, connection))
            }
            result => {
                let _ = connection.Close();
                Err(format!(
                    "Windows couldn't open the Bluetooth connection: {result:?}"
                ))
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::process::Command;

    fn pactl(args: &[&str]) -> Result<String, String> {
        let output = Command::new("pactl")
            .args(args)
            .output()
            .map_err(|e| format!("This receiver needs pactl and PipeWire or PulseAudio. {e}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }

    fn endpoints(kind: &str) -> Result<Vec<Endpoint>, String> {
        let json = pactl(&["--format=json", "list", kind])?;
        let rows: Vec<serde_json::Value> =
            serde_json::from_str(&json).map_err(|e| e.to_string())?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                let id = row["name"].as_str()?;
                if kind == "sources"
                    && !(id.starts_with("bluez_input.") || id.starts_with("bluez_source."))
                {
                    return None;
                }
                Some(Endpoint {
                    id: id.into(),
                    name: row["description"].as_str().unwrap_or(id).into(),
                })
            })
            .collect())
    }

    pub struct Receiver {
        module: u32,
        name: String,
    }
    impl Receiver {
        pub fn close(&self) -> Result<(), String> {
            pactl(&["unload-module", &self.module.to_string()]).map(drop)
        }
    }

    pub fn inspect(info: &mut BluetoothInfo) -> Result<(), String> {
        info.receiver = Some("Bluetooth audio input");
        info.active = RECEIVER.lock().as_ref().map(|r| r.name.clone());
        info.inputs = endpoints("sources")?;
        info.outputs = endpoints("sinks")?;
        Ok(())
    }

    pub fn open(id: &str, output: Option<&str>) -> Result<Receiver, String> {
        let source = endpoints("sources")?
            .into_iter()
            .find(|s| s.id == id)
            .ok_or("Connect a Bluetooth media source in system settings first")?;
        let mut args: Vec<String> = vec![
            "load-module".into(),
            "module-loopback".into(),
            format!("source={}", source.id),
            "latency_msec=80".into(),
        ];
        if let Some(sink) = output {
            if !endpoints("sinks")?.iter().any(|d| d.id == sink) {
                return Err("This output is no longer available".into());
            }
            args.push(format!("sink={sink}"));
        }
        let module = pactl(&args.iter().map(String::as_str).collect::<Vec<_>>())?
            .parse()
            .map_err(|_| "The sound server did not return a loopback id")?;
        Ok(Receiver {
            module,
            name: source.name,
        })
    }
}
