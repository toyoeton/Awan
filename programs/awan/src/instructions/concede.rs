use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, CloseAccount, Token, TokenAccount, Transfer as TokenTransfer};

use crate::{state::*, AwanError};

/// Send any unsolicited lamports left in the zero-data vault to the seller.
/// This runs last so settlement and cancellation leave no reclaimable vault dust.
pub(crate) fn sweep_vault_dust<'info>(
    vault: AccountInfo<'info>,
    seller: AccountInfo<'info>,
    duel_key: Pubkey,
    vault_bump: u8,
) -> Result<()> {
    require!(*vault.owner == System::id(), AwanError::DuelSettled);
    require!(vault.data_len() == 0, AwanError::DuelSettled);
    let remaining = vault.lamports();
    if remaining > 0 {
        let bump_seed = [vault_bump];
        let signer_seeds: &[&[u8]] = &[b"vault", duel_key.as_ref(), &bump_seed];
        let signer = &[signer_seeds];
        system_program::transfer(
            CpiContext::new_with_signer(
                System::id(),
                system_program::Transfer {
                    from: vault.clone(),
                    to: seller.clone(),
                },
                signer,
            ),
            remaining,
        )?;
    }
    require!(vault.lamports() == 0, AwanError::DuelSettled);
    Ok(())
}

/// Shared final payout and NFT movement for normal expiry settlement and concede.
pub(crate) fn settle_payout<'info>(
    duel: &Duel,
    duel_key: Pubkey,
    duel_account: AccountInfo<'info>,
    vault: AccountInfo<'info>,
    seller: AccountInfo<'info>,
    winner: AccountInfo<'info>,
    loser: AccountInfo<'info>,
    vault_nft_account: Account<'info, TokenAccount>,
    winner_nft_account: Account<'info, TokenAccount>,
    vault_bump: u8,
    winning_bid: u64,
) -> Result<()> {
    require!(winning_bid >= duel.min_price, AwanError::WinningBidBelowMin);
    let winner_refund = duel
        .max_price
        .checked_sub(winning_bid)
        .ok_or(AwanError::DuelSettled)?;
    let total_payout = winning_bid
        .checked_add(winner_refund)
        .and_then(|amount| amount.checked_add(duel.max_price))
        .ok_or(AwanError::DuelSettled)?;

    // The SOL vault is a zero-data system-owned PDA, so it has no rent reserve.
    // Check the reserve for the rent-exempt token account before moving its rent on close.
    let vault_reserve = if vault.data_len() == 0 {
        0
    } else {
        Rent::get()?.minimum_balance(vault.data_len())
    };
    require!(
        vault.lamports() >= total_payout.saturating_add(vault_reserve),
        AwanError::DuelSettled
    );
    let nft_account_info = vault_nft_account.to_account_info();
    require!(
        duel_account.lamports() >= Rent::get()?.minimum_balance(duel_account.data_len()),
        AwanError::DuelSettled
    );
    require!(
        nft_account_info.lamports() >= Rent::get()?.minimum_balance(nft_account_info.data_len()),
        AwanError::DuelSettled
    );

    let bump_seed = [vault_bump];
    let signer_seeds: &[&[u8]] = &[b"vault", duel_key.as_ref(), &bump_seed];
    let signer = &[signer_seeds];
    let escrowed_nft_amount = vault_nft_account.amount;
    require!(escrowed_nft_amount > 0, AwanError::DuelSettled);

    system_program::transfer(
        CpiContext::new_with_signer(
            System::id(),
            system_program::Transfer {
                from: vault.clone(),
                to: seller.clone(),
            },
            signer,
        ),
        winning_bid,
    )?;
    if winner_refund > 0 {
        system_program::transfer(
            CpiContext::new_with_signer(
                System::id(),
                system_program::Transfer {
                    from: vault.clone(),
                    to: winner.clone(),
                },
                signer,
            ),
            winner_refund,
        )?;
    }
    system_program::transfer(
        CpiContext::new_with_signer(
            System::id(),
            system_program::Transfer {
                from: vault.clone(),
                to: loser.clone(),
            },
            signer,
        ),
        duel.max_price,
    )?;

    token::transfer(
        CpiContext::new_with_signer(
            Token::id(),
            TokenTransfer {
                from: vault_nft_account.to_account_info(),
                to: winner_nft_account.to_account_info(),
                authority: vault.clone(),
            },
            signer,
        ),
        escrowed_nft_amount,
    )?;
    token::close_account(CpiContext::new_with_signer(
        Token::id(),
        CloseAccount {
            account: vault_nft_account.to_account_info(),
            destination: seller.clone(),
            authority: vault.clone(),
        },
        signer,
    ))?;
    sweep_vault_dust(vault, seller, duel_key, vault_bump)?;
    Ok(())
}

#[derive(Accounts)]
pub struct Concede<'info> {
    #[account(
        mut,
        constraint = conceder.key() != duel.seller @ AwanError::NotYourTurn,
        constraint = conceder.key() == duel.bidder_a || conceder.key() == duel.bidder_b @ AwanError::NotYourTurn,
    )]
    pub conceder: Signer<'info>,

    #[account(
        mut,
        close = seller,
        seeds = [b"duel", duel.nft_mint.as_ref(), duel.seller.as_ref()],
        bump = duel.bump,
        has_one = seller,
        has_one = nft_mint,
        constraint = duel.bidder_a != Pubkey::default() && duel.bidder_b != Pubkey::default() @ AwanError::DuelNotFull,
        constraint = duel.status == DuelStatus::Open @ AwanError::DuelSettled,
        constraint = Clock::get().map(|clock| clock.unix_timestamp < duel.ends_at).unwrap_or(false) @ AwanError::AuctionEnded,
    )]
    pub duel: Account<'info, Duel>,

    /// CHECK: System-owned PDA holding both deposits; address and owner are validated.
    #[account(
        mut,
        seeds = [b"vault", duel.key().as_ref()],
        bump,
        owner = system_program::ID,
    )]
    pub vault: UncheckedAccount<'info>,

    #[account(mut, address = duel.seller)]
    pub seller: SystemAccount<'info>,

    /// CHECK: Must be the other participant stored in the duel.
    #[account(
        mut,
        constraint = winner.key() == (if conceder.key() == duel.bidder_a { duel.bidder_b } else { duel.bidder_a }) @ AwanError::NotYourTurn,
    )]
    pub winner: SystemAccount<'info>,

    #[account(address = duel.nft_mint)]
    pub nft_mint: Account<'info, anchor_spl::token::Mint>,

    #[account(
        mut,
        associated_token::mint = nft_mint,
        associated_token::authority = vault,
    )]
    pub vault_nft_account: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = conceder,
        associated_token::mint = nft_mint,
        associated_token::authority = winner,
    )]
    pub winner_nft_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, anchor_spl::associated_token::AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> Concede<'info> {
    pub fn concede(&mut self, bumps: &ConcedeBumps) -> Result<()> {
        require!(
            self.duel.bidder_a != Pubkey::default() && self.duel.bidder_b != Pubkey::default(),
            AwanError::DuelNotFull
        );
        require!(self.duel.status == DuelStatus::Open, AwanError::DuelSettled);
        require!(
            self.conceder.key() != self.duel.seller,
            AwanError::NotYourTurn
        );
        require!(
            self.conceder.key() == self.duel.bidder_a || self.conceder.key() == self.duel.bidder_b,
            AwanError::NotYourTurn
        );
        require!(
            self.duel.turn == self.conceder.key(),
            AwanError::NotYourTurn
        );
        require!(
            Clock::get()?.unix_timestamp < self.duel.ends_at,
            AwanError::AuctionEnded
        );

        let (winner_key, winning_bid, loser_key) = if self.conceder.key() == self.duel.bidder_a {
            (self.duel.bidder_b, self.duel.bid_b, self.duel.bidder_a)
        } else {
            (self.duel.bidder_a, self.duel.bid_a, self.duel.bidder_b)
        };
        require!(self.winner.key() == winner_key, AwanError::NotYourTurn);
        require!(loser_key == self.conceder.key(), AwanError::NotYourTurn);

        settle_payout(
            &self.duel,
            self.duel.key(),
            self.duel.to_account_info(),
            self.vault.to_account_info(),
            self.seller.to_account_info(),
            self.winner.to_account_info(),
            self.conceder.to_account_info(),
            self.vault_nft_account.clone(),
            self.winner_nft_account.clone(),
            bumps.vault,
            winning_bid,
        )
    }
}
