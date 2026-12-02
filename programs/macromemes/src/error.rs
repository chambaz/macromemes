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
}

impl From<MacroMemesError> for ProgramError {
    fn from(error: MacroMemesError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
