use pinocchio::program_error::ProgramError;

/// Program errors. Codes are stable: clients and tests match on them.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MacroMemesError {
    UnknownInstruction = 6000,
    InvalidInstructionData = 6001,
    InvalidSymbol = 6002,
    InvalidLegs = 6003,
    InvalidLeverage = 6004,
    InvalidSlippage = 6005,
    InvalidWorldview = 6006,
    InvalidAccount = 6007,
    InvalidProgram = 6008,
    MissingTraderAccount = 6009,
    InvalidHawkeyeReturn = 6010,
    MathOverflow = 6011,
    PriceUnavailable = 6012,
    MintTooSmall = 6013,
    WorldviewInsolvent = 6014,
    InvalidAmount = 6015,
    Paused = 6016,
    MarketNotActive = 6017,
    DepositCapExceeded = 6018,
    SlippageExceeded = 6019,
    WithdrawalQueued = 6020,
    Unauthorized = 6021,
    RedeemTooSmall = 6022,
    /// Phoenix's deposit cooldown is on: a mint would block every withdrawal for its duration.
    DepositCooldownActive = 6023,
}

impl From<MacroMemesError> for ProgramError {
    fn from(error: MacroMemesError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
