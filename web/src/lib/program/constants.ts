import { address } from "@solana/kit"

/** The MacroMemes program. */
export const PROGRAM_ID = address("7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE")

export const PHOENIX_PROGRAM_ID = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih")
export const PHOENIX_LOG_AUTHORITY = address("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS")
export const PHOENIX_GLOBAL_CONFIG = address("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ")
export const HAWKEYE_PROGRAM_ID = address("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj")
export const EMBER_PROGRAM_ID = address("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy")

export const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111")
export const UPGRADEABLE_LOADER_ID = address("BPFLoaderUpgradeab1e11111111111111111111111")

/** First byte of each instruction's data (see `programs/macromemes/src/lib.rs`). */
export const TAG = { initialize: 0, viewNav: 1, mint: 2, redeem: 3, rebalance: 4, updateConfig: 5, createMetadata: 6 } as const

/** Metaplex Token Metadata, which gives the share mints a name and image in wallets. */
export const TOKEN_METADATA_PROGRAM_ID = address("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s")

/** Subaccount of the cross-margin trader account; isolated legs use 1 to 4. */
export const CROSS_SUBACCOUNT = 0
export const BPS = 10_000
/** USDC and shares both have 6 decimals; a Phoenix quote lot is one USDC atom. */
export const ATOMS_PER_USDC = 1_000_000
/** How far a leg may drift from its weight before rebalance trades it back (`REBALANCE_BAND_BPS` in rebalance.rs). */
export const REBALANCE_BAND_BPS = 1_000
/** Shares the first mint locks in the worldview's own share account (`DEAD_SHARES` in state.rs). */
export const DEAD_SHARES = 1_000_000n
