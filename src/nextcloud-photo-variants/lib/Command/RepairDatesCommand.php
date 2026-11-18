<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Command;
use OCA\PhotoVariants\Service\CaptureDates;
use OCP\Files\IRootFolder;
use OCP\Files\File;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
class RepairDatesCommand extends Command {
    public function __construct(private CaptureDates $dates,private IRootFolder $root,private IUserManager $users) { parent::__construct(); }
    protected function configure(): void {
        $this->setName('photo-variants:repair-dates')->setDescription('Restore upload dates using verified imports or explicit creation timestamps')
            ->addArgument('user',InputArgument::REQUIRED)
            ->addOption('file-id',null,InputOption::VALUE_REQUIRED|InputOption::VALUE_IS_ARRAY,'Explicit file IDs',[])
            ->addOption('apply',null,InputOption::VALUE_NONE,'Persist date metadata and modification timestamps; never change image bytes');
    }
    protected function execute(InputInterface $input,OutputInterface $output): int {
        $user=$input->getArgument('user');if (!$this->users->userExists($user)) { throw new \InvalidArgumentException('Unknown user'); }
        $ids=array_unique(array_map('intval',$input->getOption('file-id')));
        if ($ids===[] || count($ids)>200) { throw new \InvalidArgumentException('Specify between 1 and 200 file IDs'); }
        \OC_Util::setupFS($user);$folder=$this->root->getUserFolder($user);$counts=[];$changed=0;
        foreach($ids as $id) {
            $file=$folder->getFirstNodeById($id);
            if (!$file instanceof File || $file->getOwner()?->getUID()!==$user || !$file->isReadable()) { throw new \InvalidArgumentException('File unavailable'); }
            $result=$this->dates->repair($file,(bool)$input->getOption('apply'));$method=$result['method'];
            $counts[$method]=($counts[$method] ?? 0)+1;$changed+=(int)($result['changed'] ?? false);
        }
        $output->writeln(json_encode(['files'=>count($ids),'methods'=>$counts,'changed'=>$changed,'applied'=>(bool)$input->getOption('apply')]));return Command::SUCCESS;
    }
}
