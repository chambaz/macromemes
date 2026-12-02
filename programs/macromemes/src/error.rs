use pinocchio::program_error::ProgramError;

/// Program errors. Codes are stable: clients and tests match on them.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MacroMemesError {
    UnknownInstruction = 6000,
}

impl From<MacroMemesError> for ProgramError {
    fn from(error: MacroMemesError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
