mod common;

use macromemes::error::MacroMemesError;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

#[test]
fn rejects_unknown_instruction() {
    let mut context = common::setup();
    let ix = Instruction {
        program_id: common::program_id(),
        accounts: vec![],
        data: vec![255],
    };
    let err = context
        .try_send_instructions_with_metadata(vec![ix], "payer")
        .expect_err("unknown instruction must fail");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(
            0,
            InstructionError::Custom(MacroMemesError::UnknownInstruction as u32)
        )
    );
}
