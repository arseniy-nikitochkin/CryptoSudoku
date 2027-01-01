//! Instruction discriminators and argument decoding (spec 5.3).
//!
//! An instruction is one discriminator byte followed by its arguments,
//! little-endian, in the order spec 5.3 lists them. A byte argument (`cells`,
//! `solution`, `proof`, `chunk`) has a `u32` length prefix. Bytes left after the last argument are
//! an error. Every decoding failure is `InvalidInstructionData`.

use pinocchio::{error::ProgramError, ProgramResult};

/// The first byte of every instruction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Instruction {
    CreateBountySol = 0,
    CreateBountyToken = 1,
    Commit = 2,
    Reveal = 3,
    ClaimSol = 4,
    ClaimToken = 5,
    CloseBountySol = 6,
    CloseBountyToken = 7,
    CloseSubmission = 8,
    SubmitProofSol = 9,
    SubmitProofToken = 10,
    CloseWinnerRecord = 11,
    ResizeProofUpload = 12,
    WriteProofUpload = 13,
    CloseProofUpload = 14,
    SubmitUploadedProofSol = 15,
    SubmitUploadedProofToken = 16,
}

impl TryFrom<u8> for Instruction {
    type Error = ProgramError;

    fn try_from(discriminator: u8) -> Result<Self, ProgramError> {
        match discriminator {
            0 => Ok(Instruction::CreateBountySol),
            1 => Ok(Instruction::CreateBountyToken),
            2 => Ok(Instruction::Commit),
            3 => Ok(Instruction::Reveal),
            4 => Ok(Instruction::ClaimSol),
            5 => Ok(Instruction::ClaimToken),
            6 => Ok(Instruction::CloseBountySol),
            7 => Ok(Instruction::CloseBountyToken),
            8 => Ok(Instruction::CloseSubmission),
            9 => Ok(Instruction::SubmitProofSol),
            10 => Ok(Instruction::SubmitProofToken),
            11 => Ok(Instruction::CloseWinnerRecord),
            12 => Ok(Instruction::ResizeProofUpload),
            13 => Ok(Instruction::WriteProofUpload),
            14 => Ok(Instruction::CloseProofUpload),
            15 => Ok(Instruction::SubmitUploadedProofSol),
            16 => Ok(Instruction::SubmitUploadedProofToken),
            _ => Err(ProgramError::InvalidInstructionData),
        }
    }
}

/// Reads arguments front to back from the bytes after the discriminator.
pub struct ArgReader<'a> {
    data: &'a [u8],
}

impl<'a> ArgReader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        ArgReader { data }
    }

    /// The next `N` bytes.
    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], ProgramError> {
        let (head, rest) = self
            .data
            .split_first_chunk::<N>()
            .ok_or(ProgramError::InvalidInstructionData)?;
        self.data = rest;
        Ok(*head)
    }

    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        self.array().map(u8::from_le_bytes)
    }

    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        self.array().map(u16::from_le_bytes)
    }

    pub fn u32(&mut self) -> Result<u32, ProgramError> {
        self.array().map(u32::from_le_bytes)
    }

    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        self.array().map(u64::from_le_bytes)
    }

    pub fn i64(&mut self) -> Result<i64, ProgramError> {
        self.array().map(i64::from_le_bytes)
    }

    /// A byte argument: a `u32` length, then that many bytes.
    pub fn bytes(&mut self) -> Result<&'a [u8], ProgramError> {
        let len = usize::try_from(self.u32()?).map_err(|_| ProgramError::InvalidInstructionData)?;
        let (head, rest) = self
            .data
            .split_at_checked(len)
            .ok_or(ProgramError::InvalidInstructionData)?;
        self.data = rest;
        Ok(head)
    }

    /// Fails if any bytes are left.
    pub fn finish(self) -> ProgramResult {
        if self.data.is_empty() {
            Ok(())
        } else {
            Err(ProgramError::InvalidInstructionData)
        }
    }
}
