//! Deduplicate runtime layers. Never treat an estimated footprint as reclaimable.
use super::Reading;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Layers<'a> {
    tags: HashMap<u64, &'a str>,
    other: HashSet<&'a str>,
    aliases: HashSet<&'a str>,
    edges: HashMap<&'a str, Vec<&'a str>>,
    blobs: HashMap<&'a str, (u64, u64)>,
    snapshots: Vec<(bool, u64, u64)>,
}
fn bytes(s: &str) -> Option<u64> {
    s.parse::<u64>()
        .ok()?
        .checked_mul(512)
        .filter(|n| *n < 1 << 50)
}
impl<'a> Layers<'a> {
    fn read(raw: &'a str) -> Option<Self> {
        let mut l = Self::default();
        for line in raw.lines() {
            let fields = line.split_whitespace().collect::<Vec<_>>();
            match fields.as_slice() {
                ["I", "other", id] => {
                    l.other.insert(id);
                }
                ["I", "alias", id] => {
                    l.aliases.insert(id);
                }
                ["I", build, id] => {
                    if l.tags.insert(build.parse().ok()?, id).is_some() {
                        return None;
                    }
                }
                ["C", id, refs @ ..] => {
                    if l.edges.insert(id, refs.to_vec()).is_some() {
                        return None;
                    }
                }
                ["B", id, blocks, time] => {
                    if l.blobs
                        .insert(id, (bytes(blocks)?, time.parse().ok()?))
                        .is_some()
                    {
                        return None;
                    }
                }
                ["S", pak, blocks, time] => {
                    l.snapshots
                        .push((*pak == "1", bytes(blocks)?, time.parse().ok()?))
                }
                _ => return None,
            }
        }
        // Alias-only roots may belong to other images. Protect them too.
        let roots = l.tags.values().copied().collect::<HashSet<_>>();
        l.other.extend(l.aliases.difference(&roots));
        if roots.len() != l.tags.len()
            || l.blobs.len() != l.edges.len()
            || l.blobs.len() > 2048
            || !l.edges.keys().all(|k| l.blobs.contains_key(k))
        {
            return None;
        }
        Some(l)
    }
    fn visit(&self, root: &'a str, seen: &mut HashSet<&'a str>) {
        let mut stack = vec![root];
        while let Some(k) = stack.pop() {
            if seen.insert(k) {
                if let Some(children) = self.edges.get(k) {
                    stack.extend(children);
                }
            }
        }
    }
    fn estimate(&self, rows: &mut [Reading]) -> Option<Reading> {
        if rows.len() != self.tags.len() {
            return None;
        }
        let mut keep = HashSet::new();
        let mut older = HashSet::new();
        let mut running = None;
        let mut cache = vec![];
        for &root in &self.other {
            self.visit(root, &mut keep)
        }
        for row in rows {
            let Reading::Image {
                build,
                refs,
                running: n,
                cached,
                ..
            } = row
            else {
                return None;
            };
            let &root = self.tags.get(build)?;
            let created = self.blobs.get(root)?.1;
            *cached = Some(created);
            cache.push((*build, created));
            if *n > 0 {
                if running.replace(*build).is_some() {
                    return None;
                }
                self.visit(root, &mut keep);
            } else if *refs == 0 {
                self.visit(root, &mut older)
            } else {
                return None;
            }
        }
        let current = running?;
        if cache.iter().any(|(id, _)| *id > current) {
            return None;
        }
        let mut compressed = 0u64;
        for key in older.difference(&keep) {
            compressed = compressed.checked_add(self.blobs.get(key)?.0)?
        }
        // The known Paks and binary layers are unpacked close to import time.
        // Require exactly one matching pair per build; ignore unrelated writable copies.
        let mut extracted = 0u64;
        if self.snapshots.iter().filter(|s| s.0).count() != cache.len() {
            return None;
        }
        for &(build, t) in &cache {
            if cache
                .iter()
                .any(|&(b, u)| b != build && u.abs_diff(t) <= 600)
            {
                return None;
            }
            for pak in [true, false] {
                let mut matches = self
                    .snapshots
                    .iter()
                    .filter(|&&(p, _, u)| p == pak && u.abs_diff(t) <= 300);
                let size = matches.next()?.1;
                if matches.next().is_some() || size == 0 {
                    return None;
                }
                if build != current {
                    extracted = extracted.checked_add(size)?
                }
            }
        }
        (compressed > 0 && extracted > 0).then_some(Reading::Footprint {
            compressed,
            extracted,
        })
    }
}
pub(super) fn parse(raw: &str) -> Option<Vec<Reading>> {
    let (inventory, graph) = raw.split_once("INVENTORY\n")?;
    let mut rows = vec![];
    let mut seen = HashSet::new();
    for line in inventory.lines() {
        let mut r: Reading = serde_json::from_str(line).ok()?;
        let Reading::Image {
            build,
            refs,
            running,
            bytes,
            cached,
        } = &mut r
        else {
            return None;
        };
        if *running > *refs || *bytes == 0 || !seen.insert(*build) || rows.len() >= 64 {
            return None;
        }
        *cached = None;
        rows.push(r);
    }
    if rows.is_empty() {
        return None;
    }
    if let Some(layers) = graph.trim_end().strip_suffix("END").and_then(Layers::read) {
        if let Some(estimate) = layers.estimate(&mut rows) {
            rows.push(estimate)
        }
    }
    Some(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = r#"{"kind":"image","build":1,"refs":0,"running":0,"bytes":4096}
{"kind":"image","build":2,"refs":2,"running":2,"bytes":8192}
INVENTORY
I 1 a
I 2 b
I alias a
I other d
C a c d
C b c
C c
C d
B a 4 1000
B b 8 5000
B c 2 800
B d 1 700
S 1 6 1005
S 0 4 1007
S 1 8 5022
S 0 4 5024
END"#;
    #[test]
    fn counts_only_exclusive_layers() {
        let result = parse(SAMPLE).unwrap();
        assert!(matches!(
            result[2],
            Reading::Footprint {
                compressed: 2048,
                extracted: 5120
            }
        ));
        assert!(matches!(
            result[1],
            Reading::Image {
                cached: Some(5000),
                ..
            }
        ));
    }
    #[test]
    fn withhold_estimate_on_ambiguity() {
        for sample in [
            SAMPLE.replace("C a c d", "C a missing"),
            SAMPLE.replace("B c 2 800", ""),
            SAMPLE.replace("1000", "4980"),
            SAMPLE.replace("END", "SKIP"),
            SAMPLE.replace("I alias a", "I other a"),
            SAMPLE.replace("S 0 4 1007", "S 0 4 2000"),
            SAMPLE.replace("\"refs\":0", "\"refs\":1"),
        ] {
            assert_eq!(parse(&sample).unwrap().len(), 2)
        }
        assert!(parse(&SAMPLE.replace("INVENTORY", "")).is_none());
    }
}
