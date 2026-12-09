"""ZvZ role of every main-hand weapon, keyed by the item id without tier and enchantment.

role: tank | healer | support | dps.  kind: what the weapon does inside that role.
sure=False marks a classification that should be checked by a caller (new or ambiguous weapons).
Edit this table to fix a role: extract.py reads it, and the showcase "Ruoli" page lists it.
Sources: Metabattle ZvZ builds (Patch 5, Sep 2025) and in-game knowledge.
"""

T, H, S, D = "tank", "healer", "support", "dps"
MELEE, RANGED = "Melee", "Ranged"

ROLES = {
    # ------------------------------------------------------------ Arcane staffs
    "MAIN_ARCANESTAFF": (S, "Arcane", True),
    "2H_ARCANESTAFF": (S, "Arcane", True),
    "2H_ENIGMATICSTAFF": (S, "Arcane", True),
    "MAIN_ARCANESTAFF_UNDEAD": (D, RANGED, True),           # Witchwork
    "2H_ARCANESTAFF_HELL": (S, "Arcane", False),            # Occult: Metabattle lists it as ranged DPS "support build"
    "2H_ENIGMATICORB_MORGANA": (S, "Arcane", True),         # Malevolent Locus
    "2H_ARCANE_RINGPAIR_AVALON": (S, "Arcane", True),       # Evensong
    "2H_ARCANESTAFF_CRYSTAL": (D, RANGED, False),           # Astral
    # ------------------------------------------------------------ Axes
    "MAIN_AXE": (D, MELEE, True), "2H_AXE": (D, MELEE, True), "2H_HALBERD": (D, MELEE, True),
    "2H_HALBERD_MORGANA": (D, MELEE, True),                 # Carrioncaller
    "2H_SCYTHE_HELL": (D, MELEE, True),                     # Infernal Scythe
    "2H_DUALAXE_KEEPER": (D, MELEE, True),                  # Bear Paws
    "2H_AXE_AVALON": (D, MELEE, True),                      # Realmbreaker
    "2H_SCYTHE_CRYSTAL": (D, MELEE, True),                  # Crystal Reaper
    # ------------------------------------------------------------ Bows
    "2H_BOW": (D, RANGED, True), "2H_WARBOW": (D, RANGED, True), "2H_LONGBOW": (D, RANGED, True),
    "2H_LONGBOW_UNDEAD": (D, RANGED, True), "2H_BOW_HELL": (D, RANGED, True), "2H_BOW_KEEPER": (D, RANGED, True),
    "2H_BOW_AVALON": (D, RANGED, True), "2H_BOW_CRYSTAL": (D, RANGED, True),
    # ------------------------------------------------------------ Crossbows
    "MAIN_1HCROSSBOW": (D, RANGED, True), "2H_CROSSBOW": (D, RANGED, True), "2H_CROSSBOWLARGE": (D, RANGED, True),
    "2H_REPEATINGCROSSBOW_UNDEAD": (D, RANGED, True), "2H_DUALCROSSBOW_HELL": (D, RANGED, True),
    "2H_CROSSBOWLARGE_MORGANA": (D, RANGED, True), "2H_CROSSBOW_CANNON_AVALON": (D, RANGED, True),
    "2H_DUALCROSSBOW_CRYSTAL": (D, RANGED, True),
    # ------------------------------------------------------------ Cursed staffs
    "MAIN_CURSEDSTAFF": (D, RANGED, True), "2H_CURSEDSTAFF": (D, RANGED, True), "2H_DEMONICSTAFF": (D, RANGED, True),
    "MAIN_CURSEDSTAFF_UNDEAD": (S, "Curse", False),         # Lifecurse
    "2H_SKULLORB_HELL": (D, RANGED, True),                  # Cursed Skull
    "2H_CURSEDSTAFF_MORGANA": (S, "Curse", False),          # Damnation
    "MAIN_CURSEDSTAFF_AVALON": (D, RANGED, True),           # Shadowcaller
    "MAIN_CURSEDSTAFF_CRYSTAL": (D, RANGED, False),         # Rotcaller
    # ------------------------------------------------------------ Daggers
    "MAIN_DAGGER": (D, MELEE, True), "2H_DAGGERPAIR": (D, MELEE, True), "2H_CLAWPAIR": (D, MELEE, True),
    "MAIN_RAPIER_MORGANA": (D, MELEE, True), "MAIN_DAGGER_HELL": (D, MELEE, True),
    "2H_DUALSICKLE_UNDEAD": (D, MELEE, True), "2H_DAGGER_KATAR_AVALON": (D, MELEE, True),
    "2H_DAGGERPAIR_CRYSTAL": (D, MELEE, True),
    # ------------------------------------------------------------ Fire staffs
    "MAIN_FIRESTAFF": (D, RANGED, True), "2H_FIRESTAFF": (D, RANGED, True), "2H_INFERNOSTAFF": (D, RANGED, True),
    "MAIN_FIRESTAFF_KEEPER": (D, RANGED, True), "2H_FIRESTAFF_HELL": (D, RANGED, True),
    "2H_INFERNOSTAFF_MORGANA": (D, RANGED, True), "2H_FIRE_RINGPAIR_AVALON": (D, RANGED, True),
    "MAIN_FIRESTAFF_CRYSTAL": (D, RANGED, True),
    # ------------------------------------------------------------ Frost staffs
    "MAIN_FROSTSTAFF": (D, RANGED, True), "2H_FROSTSTAFF": (D, RANGED, True), "2H_GLACIALSTAFF": (D, RANGED, True),
    "MAIN_FROSTSTAFF_KEEPER": (D, RANGED, True),            # Hoarfrost
    "2H_ICEGAUNTLETS_HELL": (S, "Frost", True),             # Icicle Staff: Metabattle ZvZ support
    "2H_ICECRYSTAL_UNDEAD": (D, RANGED, True),              # Permafrost Prism
    "MAIN_FROSTSTAFF_AVALON": (D, RANGED, True),            # Chillhowl
    "2H_FROSTSTAFF_CRYSTAL": (D, RANGED, True),             # Arctic Staff
    # ------------------------------------------------------------ Hammers
    "MAIN_HAMMER": (T, "Hammer", True), "2H_POLEHAMMER": (T, "Hammer", True), "2H_HAMMER": (T, "Hammer", True),
    "2H_HAMMER_UNDEAD": (T, "Hammer", True), "2H_DUALHAMMER_HELL": (T, "Hammer", True),
    "2H_RAM_KEEPER": (T, "Hammer", True), "2H_HAMMER_AVALON": (T, "Hammer", True), "2H_HAMMER_CRYSTAL": (T, "Hammer", True),
    # ------------------------------------------------------------ Holy staffs
    "MAIN_HOLYSTAFF": (H, "Holy", True), "2H_HOLYSTAFF": (H, "Holy", True), "2H_DIVINESTAFF": (H, "Holy", True),
    "MAIN_HOLYSTAFF_MORGANA": (H, "Holy", True), "2H_HOLYSTAFF_HELL": (H, "Holy", True),
    "2H_HOLYSTAFF_UNDEAD": (H, "Holy", True), "MAIN_HOLYSTAFF_AVALON": (H, "Holy", True),
    "2H_HOLYSTAFF_CRYSTAL": (H, "Holy", True),
    # ------------------------------------------------------------ Nature staffs
    "MAIN_NATURESTAFF": (H, "Nature", True), "2H_NATURESTAFF": (H, "Nature", True), "2H_WILDSTAFF": (H, "Nature", True),
    "MAIN_NATURESTAFF_KEEPER": (H, "Nature", True), "2H_NATURESTAFF_HELL": (H, "Nature", True),
    "2H_NATURESTAFF_KEEPER": (H, "Nature", True), "MAIN_NATURESTAFF_AVALON": (H, "Nature", True),
    "MAIN_NATURESTAFF_CRYSTAL": (H, "Nature", True),
    # ------------------------------------------------------------ Maces
    "MAIN_MACE": (T, "Mace", True), "2H_MACE": (T, "Mace", True), "2H_FLAIL": (T, "Mace", True),
    "MAIN_ROCKMACE_KEEPER": (T, "Mace", True), "MAIN_MACE_HELL": (T, "Mace", True),
    "2H_MACE_MORGANA": (T, "Mace", True), "2H_DUALMACE_AVALON": (T, "Mace", True),  # Oathkeepers: Metabattle ZvZ tank
    "MAIN_MACE_CRYSTAL": (T, "Mace", True),
    # ------------------------------------------------------------ Quarterstaffs
    "2H_QUARTERSTAFF": (T, "Staff", True), "2H_IRONCLADEDSTAFF": (T, "Staff", True),
    "2H_DOUBLEBLADEDSTAFF": (D, MELEE, True),
    "2H_COMBATSTAFF_MORGANA": (S, "Staff", False),          # Black Monk Stave
    "2H_TWINSCYTHE_HELL": (D, MELEE, True),                 # Soulscythe
    "2H_ROCKSTAFF_KEEPER": (T, "Staff", True),              # Staff of Balance: Metabattle ZvZ tank
    "2H_QUARTERSTAFF_AVALON": (S, "Staff", False),          # Grailseeker
    "2H_DOUBLEBLADEDSTAFF_CRYSTAL": (D, MELEE, True),       # Phantom Twinblade
    # ------------------------------------------------------------ Spears
    "MAIN_SPEAR": (D, MELEE, True), "2H_SPEAR": (D, MELEE, True), "2H_GLAIVE": (D, MELEE, True),
    "MAIN_SPEAR_KEEPER": (D, MELEE, True), "2H_HARPOON_HELL": (D, MELEE, True), "2H_TRIDENT_UNDEAD": (D, MELEE, True),
    "MAIN_SPEAR_LANCE_AVALON": (D, MELEE, True), "2H_GLAIVE_CRYSTAL": (D, MELEE, True),
    # ------------------------------------------------------------ Swords
    "MAIN_SWORD": (D, MELEE, True), "2H_CLAYMORE": (D, MELEE, True), "2H_DUALSWORD": (D, MELEE, True),
    "MAIN_SCIMITAR_MORGANA": (D, MELEE, True), "2H_CLEAVER_HELL": (D, MELEE, True),
    "2H_DUALSCIMITAR_UNDEAD": (D, MELEE, True), "2H_CLAYMORE_AVALON": (D, MELEE, True), "MAIN_SWORD_CRYSTAL": (D, MELEE, True),
    # ------------------------------------------------------------ War gloves
    "2H_KNUCKLES_SET1": (D, MELEE, True), "2H_KNUCKLES_SET2": (D, MELEE, True), "2H_KNUCKLES_SET3": (D, MELEE, True),
    "2H_KNUCKLES_KEEPER": (D, MELEE, True), "2H_KNUCKLES_HELL": (D, MELEE, True), "2H_KNUCKLES_MORGANA": (D, MELEE, True),
    "2H_KNUCKLES_AVALON": (D, MELEE, True), "2H_KNUCKLES_CRYSTAL": (D, MELEE, False),  # Forcepulse Bracers
    # ------------------------------------------------------------ Shapeshifter staffs (no Metabattle ZvZ build yet)
    "2H_SHAPESHIFTER_SET1": (D, MELEE, False),              # Prowling Staff
    "2H_SHAPESHIFTER_SET2": (T, "Shapeshifter", False),     # Rootbound Staff
    "2H_SHAPESHIFTER_SET3": (S, "Shapeshifter", False),     # Primal Staff: Metabattle "great support, tanky"
    "2H_SHAPESHIFTER_MORGANA": (D, MELEE, False),           # Bloodmoon Staff
    "2H_SHAPESHIFTER_HELL": (D, RANGED, False),             # Hellspawn Staff
    "2H_SHAPESHIFTER_KEEPER": (T, "Shapeshifter", False),   # Earthrune Staff
    "2H_SHAPESHIFTER_AVALON": (S, "Shapeshifter", False),   # Lightcaller Staff
    "2H_SHAPESHIFTER_CRYSTAL": (D, RANGED, False),          # Stillgaze Staff
}

# Families whose every weapon shares one role, used only for ids missing from ROLES.
FAMILY = [("HOLYSTAFF", H), ("NATURESTAFF", H), ("HAMMER", T), ("MACE", T), ("SWORD", D), ("AXE", D),
          ("DAGGER", D), ("SPEAR", D), ("KNUCKLES", D), ("BOW", D), ("CROSSBOW", D), ("FIRESTAFF", D)]


def classify(base):
    """(role, kind, sure) for a weapon id without tier/enchant; unknown weapons are never called DPS."""
    if base in ROLES:
        return ROLES[base]
    for needle, role in FAMILY:
        if needle in base:
            return (role, "", False)
    return ("unknown", "", False)
