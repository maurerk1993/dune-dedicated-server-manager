use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

const ITEMS_JSON: &[u8] = include_bytes!("../../data/items.json");
const VEHICLES_JSON: &[u8] = include_bytes!("../../data/vehicles.json");
const SKILL_MODULES_JSON: &[u8] = include_bytes!("../../data/skill-modules.json");
const JOURNEY_NODES_JSON: &[u8] = include_bytes!("../../data/journey-nodes.json");
const XP_EVENT_TAGS_JSON: &[u8] = include_bytes!("../../data/xp-event-tags.json");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub category: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub gradeable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<u32>,
    #[serde(rename = "stackMax", default, skip_serializing_if = "Option::is_none")]
    pub stack_max: Option<u32>,
    /// Search visibility, not proof that the game accepts a grant. Older catalogs omit this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub availability: Option<ItemAvailability>,
    /// Historical display labels that resolve to the same canonical template ID.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ItemAvailability {
    ReferenceOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Vehicle {
    pub id: String,
    pub actor_class: String,
    #[serde(default)]
    pub templates: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillModule {
    pub id: String,
    pub name: String,
    pub category: String,
    #[serde(rename = "maxLevel", default = "default_max_level")]
    pub max_level: u32,
}

fn default_max_level() -> u32 {
    1
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XpEventTag {
    /// Full XP.* GameplayTag from DT_XPEventsDataTable.
    pub id: String,
    /// Family (e.g. "XP.Combat") for grouping in the picker.
    pub family: String,
    /// XP constant row name (e.g. "Small", "Large") — informational.
    pub constant: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JourneyNode {
    /// Full dotted path the server expects (e.g.
    /// `DA_MQ_ANewBeginning.Aql No 1.Craft the Stillsuit`).
    pub id: String,
    /// Display label — last segment of the path.
    pub label: String,
    /// Parent journey card name.
    pub card: String,
    /// Category folder name (MainQuests, SideQuests, …).
    pub category: String,
}

static ITEMS: Lazy<Vec<Item>> =
    Lazy::new(|| serde_json::from_slice(ITEMS_JSON).expect("embedded items.json is valid"));
static VEHICLES: Lazy<Vec<Vehicle>> =
    Lazy::new(|| serde_json::from_slice(VEHICLES_JSON).expect("embedded vehicles.json is valid"));
static SKILL_MODULES: Lazy<Vec<SkillModule>> = Lazy::new(|| {
    serde_json::from_slice(SKILL_MODULES_JSON).expect("embedded skill-modules.json is valid")
});
static JOURNEY_NODES: Lazy<Vec<JourneyNode>> = Lazy::new(|| {
    serde_json::from_slice(JOURNEY_NODES_JSON).expect("embedded journey-nodes.json is valid")
});
static XP_EVENT_TAGS: Lazy<Vec<XpEventTag>> = Lazy::new(|| {
    serde_json::from_slice(XP_EVENT_TAGS_JSON).expect("embedded xp-event-tags.json is valid")
});

pub fn items() -> &'static [Item] {
    &ITEMS
}

pub fn vehicles() -> &'static [Vehicle] {
    &VEHICLES
}

pub fn skill_modules() -> &'static [SkillModule] {
    &SKILL_MODULES
}

pub fn journey_nodes() -> &'static [JourneyNode] {
    &JOURNEY_NODES
}

pub fn xp_event_tags() -> &'static [XpEventTag] {
    &XP_EVENT_TAGS
}

pub fn search_items(query: &str, limit: u32) -> Vec<Item> {
    search_items_in(items(), query, limit)
}

pub fn search_items_in(all: &[Item], query: &str, limit: u32) -> Vec<Item> {
    let q = query.trim().to_lowercase();
    let cap = limit.clamp(1, 200) as usize;
    if q.is_empty() {
        return all
            .iter()
            .filter(|item| item.availability != Some(ItemAvailability::ReferenceOnly))
            .take(50.min(cap))
            .cloned()
            .collect();
    }
    let mut scored: Vec<(u32, &Item)> = all
        .iter()
        .filter_map(|item| {
            if item.availability == Some(ItemAvailability::ReferenceOnly)
                && !item.id.eq_ignore_ascii_case(&q)
            {
                return None;
            }
            let mut s = score_text(&q, &item.id, &item.name);
            for alias in &item.aliases {
                s = s.max(score_text(&q, &item.id, alias));
            }
            if s > 0 {
                Some((s, item))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(cap)
        .map(|(_, it)| it.clone())
        .collect()
}

pub fn find_item(id: &str) -> Option<Item> {
    find_item_in(items(), id)
}

pub fn find_item_in(all: &[Item], id: &str) -> Option<Item> {
    let needle = id.trim();
    if needle.is_empty() {
        return None;
    }
    all.iter()
        .find(|item| item.id.eq_ignore_ascii_case(needle))
        .cloned()
}

pub fn search_xp_event_tags(query: &str, limit: u32) -> Vec<XpEventTag> {
    let q = query.trim().to_lowercase();
    let cap = limit.clamp(1, 100) as usize;
    let all = xp_event_tags();
    if q.is_empty() {
        return all.iter().take(50.min(cap)).cloned().collect();
    }
    let mut scored: Vec<(u32, &XpEventTag)> = all
        .iter()
        .filter_map(|t| {
            let s = score_text(&q, &t.id, &t.constant);
            if s > 0 {
                Some((s, t))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(cap)
        .map(|(_, t)| t.clone())
        .collect()
}

pub fn search_journey_nodes(query: &str, limit: u32) -> Vec<JourneyNode> {
    let q = query.trim().to_lowercase();
    let cap = limit.clamp(1, 300) as usize;
    let all = journey_nodes();
    if q.is_empty() {
        return all.iter().take(80.min(cap)).cloned().collect();
    }
    let mut scored: Vec<(u32, &JourneyNode)> = all
        .iter()
        .filter_map(|n| {
            let s = score_text(&q, &n.id, &n.label);
            if s > 0 {
                Some((s, n))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(cap)
        .map(|(_, n)| n.clone())
        .collect()
}

pub fn search_skill_modules(query: &str, limit: u32) -> Vec<SkillModule> {
    let q = query.trim().to_lowercase();
    let cap = limit.clamp(1, 200) as usize;
    let all = skill_modules();
    if q.is_empty() {
        return all.iter().take(50.min(cap)).cloned().collect();
    }
    let mut scored: Vec<(u32, &SkillModule)> = all
        .iter()
        .filter_map(|m| {
            let s = score_text(&q, &m.id, &m.name);
            if s > 0 {
                Some((s, m))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(cap)
        .map(|(_, m)| m.clone())
        .collect()
}

pub fn search_vehicles(query: &str, limit: u32) -> Vec<Vehicle> {
    let q = query.trim().to_lowercase();
    let cap = limit.clamp(1, 100) as usize;
    let all = vehicles();
    if q.is_empty() {
        return all.iter().take(20.min(cap)).cloned().collect();
    }
    let mut scored: Vec<(u32, &Vehicle)> = all
        .iter()
        .filter_map(|v| {
            let s = score_text(&q, &v.id, &v.actor_class);
            if s > 0 {
                Some((s, v))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(cap)
        .map(|(_, v)| v.clone())
        .collect()
}

/// Faithful port of `scoreText` from `src/admin/data.ts`.
/// 1000 = exact id, 500 = id prefix, 300 = name prefix, 200 = id contains,
/// 100 = name contains, 50 = all words present.
fn score_text(query: &str, id: &str, name: &str) -> u32 {
    let id_lower = id.to_lowercase();
    let name_lower = name.to_lowercase();
    if id_lower == query {
        return 1000;
    }
    let mut score = 0;
    if id_lower.starts_with(query) {
        score = score.max(500);
    }
    if name_lower.starts_with(query) {
        score = score.max(300);
    }
    if score == 0 && id_lower.contains(query) {
        score = 200;
    }
    if score == 0 && name_lower.contains(query) {
        score = 100;
    }
    if score == 0 {
        let words: Vec<&str> = query.split_whitespace().collect();
        if words.len() > 1
            && words
                .iter()
                .all(|w| id_lower.contains(w) || name_lower.contains(w))
        {
            score = 50;
        }
    }
    score
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_load_and_have_rows() {
        assert!(!items().is_empty());
        assert!(!vehicles().is_empty());
    }

    #[test]
    fn scoring_prefers_exact_id() {
        let id = items()[0].id.clone();
        let results = search_items(&id, 10);
        assert!(!results.is_empty());
        assert_eq!(results[0].id, id);
    }

    #[test]
    fn marked_entries_are_searchable_only_by_complete_id() {
        let rows: Vec<Item> = serde_json::from_value(serde_json::json!([
            {"id":"PolarPart", "name":"Polar Prototype", "category":"misc", "source":"Misc",
             "availability":"referenceOnly"},
            {"id":"PolarPartKit", "name":"Polar Prototype Kit", "category":"misc", "source":"Misc"}
        ]))
        .unwrap();
        for query in ["", "Polar", "Prototype", "Polar Prototype"] {
            let results = search_items_in(&rows, query, 1);
            assert_eq!(results.len(), 1);
            assert_eq!(results[0].id, "PolarPartKit");
        }
        let exact = search_items_in(&rows, "  polarPART  ", 1);
        assert_eq!(exact[0].id, "PolarPart");
        assert_eq!(
            serde_json::to_value(&exact[0]).unwrap()["availability"],
            "referenceOnly"
        );
        assert!(serde_json::to_value(&rows[1])
            .unwrap()
            .get("availability")
            .is_none());
    }

    #[test]
    fn empty_query_returns_default_slice() {
        let r = search_items("", 50);
        assert!(!r.is_empty());
        assert!(r.len() <= 50);
    }

    #[test]
    fn aliases_resolve_to_the_canonical_id_without_creating_a_second_item() {
        let rows: Vec<Item> = serde_json::from_value(serde_json::json!([
            {"id":"FixtureItem", "name":"Current Name", "category":"misc", "source":"Misc",
             "aliases":["Former Name", "Other Former Name"], "gradeable":true, "tier":6, "stackMax":1}
        ]))
        .unwrap();
        for query in ["fixtureITEM", "current", "former name"] {
            let results = search_items_in(&rows, query, 10);
            assert_eq!(results.len(), 1);
            assert_eq!(results[0].id, "FixtureItem");
            assert!(results[0].gradeable);
        }
        assert!(find_item_in(&rows, "Former Name").is_none()); // grants require a template ID
    }

    #[test]
    fn find_item_matches_exact_id_case_insensitively() {
        let id = items()[0].id.clone();
        let lower = id.to_lowercase();
        let found = find_item(&lower).expect("item found");
        assert_eq!(found.id, id);
    }

    #[test]
    fn gradeable_catalog_metadata_loads() {
        let item = find_item("T6_Augment_Acuracy1").expect("known gradeable item");
        assert!(item.gradeable);
        assert_eq!(item.tier, Some(6));
        assert_eq!(item.stack_max, Some(1));
    }

    #[test]
    fn stackable_catalog_metadata_loads() {
        let item = find_item("AluminiumBar").expect("known stackable item");
        assert_eq!(item.stack_max, Some(500));
    }

    #[test]
    fn blood_and_ice_picker_regression() {
        // These are template lookups in the embedded catalog, never grant tests.
        for (query, id) in [
            ("The Beast's Tithe", "B1C4_Unique_Dirk1"),
            ("Chromium Ingot", "ChromiumIngot"),
            ("Thermal Stabilizer", "B1C4_ThermalNeutralizer"),
            ("Clapper Mk2", "UniqueThumper_02"),
            ("Clapper Mk3", "UniqueThumper_03"),
        ] {
            let matches = search_items(query, 30);
            assert!(matches.iter().any(|item| item.id == id), "{query} -> {id}");
        }
        let unavailable = search_items("d_advancedstillsuit", 1);
        assert_eq!(
            unavailable[0].availability,
            Some(ItemAvailability::ReferenceOnly)
        );
        assert!(search_items("advanced stillsuit", 200)
            .iter()
            .all(|item| item.id != unavailable[0].id));
        let dirk = find_item("B1C4_Unique_Dirk1").unwrap();
        assert!(!dirk.gradeable, "unique is not evidence of gradeability");
    }
}
