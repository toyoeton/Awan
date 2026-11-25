use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::{instructions::concede::settle_payout, state::*, AwanError};

#[derive(Accounts)]
pub struct Finalize<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        close = seller,
        seeds = [b"duel", duel.nft_mint.as_ref(), duel.seller.as_ref()],
        bump = duel.bump,
    )]
    pub duel: Account<'info, Duel>,

    /// CHECK: PDA owns the SOL escrow and is the NFT token authority.
    #[account(mut, seeds = [b"vault", duel.key().as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,

    /// CHECK: constrained to the seller recorded in the duel.
    #[account(mut, address = duel.seller)]
    pub seller: SystemAccount<'info>,

    /// CHECK: constrained below to the winning bidder.
    #[account(mut)]
    pub winner: SystemAccount<'info>,

    /// CHECK: constrained below to the losing bidder.
    #[account(mut)]
    pub loser: SystemAccount<'info>,

    pub nft_mint: Account<'info, Mint>,

    #[account(
        mut,
        associated_token::mint = nft_mint,
        associated_token::authority = vault,
    )]
    pub vault_nft_account: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = nft_mint,
        associated_token::authority = winner,
    )]
    pub winner_nft_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> Finalize<'info> {
    pub fn finalize(&mut self, bumps: &FinalizeBumps) -> Result<()> {
        require!(self.duel.status == DuelStatus::Open, AwanError::DuelSettled);
        require!(
            Clock::get()?.unix_timestamp >= self.duel.ends_at,
            AwanError::AuctionStillOpen
        );
        require!(
            self.nft_mint.key() == self.duel.nft_mint,
            AwanError::DuelSettled
        );

        // Bidder B wins an exact tie because they joined second and submitted the later opening bid.
        let (winner_key, loser_key, winning_bid) = if self.duel.bid_a > self.duel.bid_b {
            (self.duel.bidder_a, self.duel.bidder_b, self.duel.bid_a)
        } else {
            (self.duel.bidder_b, self.duel.bidder_a, self.duel.bid_b)
        };
        require!(self.winner.key() == winner_key, AwanError::NotYourTurn);
        require!(self.loser.key() == loser_key, AwanError::NotYourTurn);

        let duel_key = self.duel.key();
        settle_payout(
            &self.duel,
            duel_key,
            self.duel.to_account_info(),
            self.vault.to_account_info(),
            self.seller.to_account_info(),
            self.winner.to_account_info(),
            self.loser.to_account_info(),
            self.vault_nft_account.clone(),
            self.winner_nft_account.clone(),
            bumps.vault,
            winning_bid,
        )
    }
}
